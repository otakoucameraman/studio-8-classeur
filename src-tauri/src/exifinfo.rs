//! Infos de prise de vue pour le panneau de droite.

use serde::Serialize;
use std::fs::File;
use std::io::{BufReader, Cursor};
use std::path::Path;

/// Les chiffres de la prise de vue, pour trier et filtrer dans la Bibliothèque.
#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Shot {
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub iso: Option<u32>,
    pub focal: Option<f32>,
    pub aperture: Option<f32>,
    pub shutter: Option<String>,
    pub taken: Option<String>,
    /// Temps de pose en secondes.
    pub shutter_sec: Option<f32>,
    pub bias: Option<f32>,
    pub make: Option<String>,
    pub serial: Option<String>,
    pub owner: Option<String>,
    pub program: Option<&'static str>,
    pub mode: Option<&'static str>,
    pub metering: Option<&'static str>,
    pub flash: Option<&'static str>,
    pub wb: Option<&'static str>,
    pub gps: bool,
    /// Dimensions telles qu'on voit la photo (une fois redressée).
    pub width: Option<u32>,
    pub height: Option<u32>,
}

/// Les champs EXIF de l'image principale, quel que soit le fichier d'où ils viennent.
struct Ex(Vec<exif::Field>);

impl Ex {
    fn get(&self, t: exif::Tag) -> Option<&exif::Field> {
        self.0.iter().find(|f| f.tag == t)
    }
}

/// Lit un bloc TIFF/EXIF en gardant ce qui est lisible, même si une partie est abîmée.
fn raw(b: Vec<u8>) -> Option<exif::Exif> {
    exif::Reader::new()
        .continue_on_error(true)
        .read_raw(b)
        .or_else(|e| e.distill_partial_result(|_| {}))
        .ok()
}

fn primary(ex: &exif::Exif) -> impl Iterator<Item = exif::Field> + '_ {
    ex.fields().filter(|f| f.ifd_num == exif::In::PRIMARY).cloned()
}

fn from_embedded(path: &Path) -> Option<Ex> {
    let (b, _, _) = crate::render::embedded(path, 0).ok()?;
    let ex = exif::Reader::new().read_from_container(&mut Cursor::new(b)).ok()?;
    Some(Ex(primary(&ex).collect()))
}

/// Canon CR3 : les EXIF sont dans les boîtes CMT1 (appareil, date) et CMT2 (réglages).
fn cr3(path: &Path) -> Option<Ex> {
    use crate::preview::{boxes, Src, CMT_UUID};
    let mut s = Src::open(path).ok()?;
    let len = s.len;
    let mut out = Vec::new();
    for (t, c, end) in boxes(&mut s, 0, len) {
        if &t != b"moov" {
            continue;
        }
        for (t2, c2, end2) in boxes(&mut s, c, end) {
            if &t2 != b"uuid" || s.bytes(c2, 16).ok().as_deref() != Some(&CMT_UUID[..]) {
                continue;
            }
            for (t3, c3, end3) in boxes(&mut s, c2 + 16, end2) {
                if !matches!(&t3, b"CMT1" | b"CMT2" | b"CMT4") {
                    continue;
                }
                let Ok(b) = s.bytes(c3, (end3 - c3).min(4 << 20) as usize) else { continue };
                let Some(ex) = raw(b) else { continue };
                for mut f in primary(&ex) {
                    // Dans CMT2, kamadak range les champs EXIF comme des champs TIFF.
                    if f.tag.context() == exif::Context::Tiff {
                        match &t3 {
                            b"CMT2" => f.tag = exif::Tag(exif::Context::Exif, f.tag.number()),
                            b"CMT4" => f.tag = exif::Tag(exif::Context::Gps, f.tag.number()),
                            _ => {}
                        }
                    }
                    out.push(f);
                }
            }
        }
    }
    (!out.is_empty()).then_some(Ex(out))
}

fn read_exif(path: &Path) -> Option<Ex> {
    use std::io::{Read, Seek, SeekFrom};
    let ext = path.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
    let kind = crate::scan::kind_of(&ext);
    let mut f = File::open(path).ok()?;
    let mut head = Vec::new();
    (&mut f).take(16).read_to_end(&mut head).ok()?;
    if head.len() < 12 {
        return None;
    }
    // TIFF et RAW TIFF (ORF et RW2 ont une signature à eux) : on ne lit que le début.
    let tiff = matches!(&head[..4], b"II*\0" | b"MM\0*" | b"IIRO" | b"IIRS" | b"IIU\0");
    if tiff {
        f.seek(SeekFrom::Start(0)).ok()?;
        let mut b = Vec::new();
        (&mut f).take(4 << 20).read_to_end(&mut b).ok()?;
        if b.starts_with(b"II") {
            b[2] = b'*';
            b[3] = 0;
        }
        if let Some(ex) = raw(b) {
            return Some(Ex(primary(&ex).collect()));
        }
        // Jamais tout le fichier (un TIFF peut faire des centaines de Mo).
        return if kind == Some("raw") { from_embedded(path) } else { None };
    }
    if head.starts_with(b"FUJIFILM") {
        return from_embedded(path);
    }
    if &head[4..8] == b"ftyp" && &head[8..12] == b"crx " {
        return cr3(path);
    }
    f.seek(SeekFrom::Start(0)).ok()?;
    let ex = exif::Reader::new()
        .continue_on_error(true)
        .read_from_container(&mut BufReader::new(&mut f))
        .or_else(|e| e.distill_partial_result(|_| {}))
        .ok();
    match ex {
        Some(ex) => Some(Ex(primary(&ex).collect())),
        None if matches!(kind, Some("raw") | Some("psd")) => from_embedded(path),
        None => None,
    }
}

fn text(ex: &Ex, t: exif::Tag) -> Option<String> {
    ex.get(t)
        .map(|f| f.display_value().with_unit(f).to_string())
        .map(|s| s.trim_matches('"').trim().to_string())
        .filter(|s| !s.is_empty())
}

/// « Nikon Z 8 » plutôt que « NIKON CORPORATION NIKON Z 8 ».
fn camera(ex: &Ex) -> Option<String> {
    let make = text(ex, exif::Tag::Make).unwrap_or_default();
    let model = text(ex, exif::Tag::Model)?;
    let first = make.split_whitespace().next().unwrap_or("");
    Some(if !first.is_empty() && model.to_lowercase().contains(&first.to_lowercase()) {
        model
    } else {
        format!("{make} {model}").trim().to_string()
    })
}

fn rational(ex: &Ex, t: exif::Tag) -> Option<f32> {
    match &ex.get(t)?.value {
        exif::Value::Rational(v) if !v.is_empty() && v[0].denom != 0 => Some(v[0].to_f64() as f32),
        _ => None,
    }
}

/// Au-delà de 65535, la vraie valeur est dans ISOSpeed, REI ou SOS (EXIF 2.3).
fn iso(ex: &Ex) -> Option<u32> {
    use exif::Tag as T;
    let get = |t| ex.get(t).and_then(|f| f.value.get_uint(0)).filter(|&v| v > 0);
    match get(T::PhotographicSensitivity) {
        Some(v) if v != 65535 => Some(v),
        ps => get(T::ISOSpeed).or_else(|| get(T::RecommendedExposureIndex)).or_else(|| get(T::StandardOutputSensitivity)).or(ps),
    }
}

fn taken(ex: &Ex) -> Option<String> {
    use exif::Tag as T;
    [T::DateTimeOriginal, T::DateTimeDigitized, T::DateTime].into_iter().find_map(|t| match &ex.get(t)?.value {
        exif::Value::Ascii(v) if !v.is_empty() => {
            let d = exif::DateTime::from_ascii(&v[0]).ok()?;
            if d.year == 0 || d.month == 0 || d.day == 0 {
                return None; // horloge non réglée
            }
            Some(format!(
                "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
                d.year, d.month, d.day, d.hour, d.minute, d.second
            ))
        }
        _ => None,
    })
}

/// Date de prise de vue seule (HEIC, PNG, WebP).
pub fn taken_at(path: &Path) -> Option<String> {
    taken(&read_exif(path)?)
}

fn uint(ex: &Ex, t: exif::Tag) -> Option<u32> {
    ex.get(t).and_then(|f| f.value.get_uint(0))
}

/// Largeur et hauteur de la photo, redressée.
fn size(path: &Path, ex: Option<&Ex>) -> Option<(u32, u32)> {
    use exif::Tag as T;
    let ext = path.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
    let (w, h) = if crate::scan::kind_of(&ext) == Some("raw") {
        // Certains RAW n'annoncent que leur vignette : on prend alors leur plus grand aperçu.
        ex.and_then(|e| Some((uint(e, T::PixelXDimension)?, uint(e, T::PixelYDimension)?)))
            .filter(|(w, h)| w.max(h) > &1000)
            .or_else(|| crate::preview::analyze(path).ok()?.1.pick(0).map(|j| (j.w, j.h)))
    } else {
        image::image_dimensions(path)
            .ok()
            .or_else(|| ex.and_then(|e| Some((uint(e, T::PixelXDimension)?, uint(e, T::PixelYDimension)?))))
    }
    .filter(|(w, h)| *w > 0 && *h > 0)?;
    let o = crate::xmp::orientation(path).map(u32::from).or_else(|| ex.and_then(|e| uint(e, T::Orientation))).unwrap_or(1);
    Some(if (5..=8).contains(&o) { (h, w) } else { (w, h) })
}

pub fn shot(path: &Path) -> Shot {
    use exif::Tag as T;
    let ex = read_exif(path);
    let (width, height) = size(path, ex.as_ref()).unzip();
    let Some(ex) = ex else { return Shot { width, height, ..Default::default() } };
    let get = |t| uint(&ex, t);
    Shot {
        shutter_sec: rational(&ex, T::ExposureTime).filter(|&v| v > 0.0),
        bias: match ex.get(T::ExposureBiasValue).map(|f| &f.value) {
            Some(exif::Value::SRational(v)) if !v.is_empty() && v[0].denom != 0 => Some(v[0].to_f64() as f32),
            _ => None,
        },
        make: text(&ex, T::Make),
        serial: text(&ex, T::BodySerialNumber),
        owner: text(&ex, T::CameraOwnerName).or_else(|| text(&ex, T::Artist)),
        program: get(T::ExposureProgram).and_then(|v| Some(match v {
            1 => "Manuel",
            2 => "Programme",
            3 => "Priorité ouverture",
            4 => "Priorité vitesse",
            5 => "Créatif",
            6 => "Action",
            7 => "Portrait",
            8 => "Paysage",
            _ => return None,
        })),
        mode: get(T::ExposureMode).and_then(|v| Some(match v {
            0 => "Auto",
            1 => "Manuel",
            2 => "Bracketing auto",
            _ => return None,
        })),
        metering: get(T::MeteringMode).and_then(|v| Some(match v {
            1 => "Moyenne",
            2 => "Pondérée centrale",
            3 => "Spot",
            4 => "Multi-spot",
            5 => "Matricielle",
            6 => "Partielle",
            _ => return None,
        })),
        flash: get(T::Flash).map(|v| if v & 1 == 1 { "Déclenché" } else { "Non déclenché" }),
        wb: get(T::WhiteBalance).and_then(|v| Some(match v {
            0 => "Auto",
            1 => "Manuelle",
            _ => return None,
        })),
        gps: ex.get(T::GPSLatitude).is_some(),
        width,
        height,
        camera: camera(&ex),
        lens: text(&ex, exif::Tag::LensModel),
        iso: iso(&ex),
        focal: rational(&ex, exif::Tag::FocalLength).filter(|&v| v > 0.0),
        aperture: rational(&ex, exif::Tag::FNumber).filter(|&v| v > 0.0),
        shutter: text(&ex, exif::Tag::ExposureTime),
        taken: taken(&ex),
    }
}

pub fn info(path: &Path) -> Vec<(String, String)> {
    let Some(ex) = read_exif(path) else { return Vec::new() };
    let get = |t: exif::Tag| text(&ex, t);
    let mut out: Vec<(String, String)> = Vec::new();
    let mut push = |l: &str, v: Option<String>| {
        if let Some(v) = v {
            out.push((l.into(), v));
        }
    };
    push("Appareil", camera(&ex));
    push("Objectif", get(exif::Tag::LensModel));
    push("Prise de vue", taken(&ex));
    push("Vitesse", get(exif::Tag::ExposureTime));
    push("Ouverture", get(exif::Tag::FNumber));
    push("ISO", iso(&ex).map(|v| v.to_string()));
    push("Focale", get(exif::Tag::FocalLength));
    push("Correction", get(exif::Tag::ExposureBiasValue));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// TIFF petit-boutiste : IFD0 (avec Make/Model/DateTime) et un IFD EXIF.
    /// Chaque entrée : (tag, type, nombre, octets).
    fn tiff(ifd0: &[(u16, u16, u32, Vec<u8>)], exif_ifd: &[(u16, u16, u32, Vec<u8>)]) -> Vec<u8> {
        fn ifd(out: &mut Vec<u8>, at: usize, e: &[(u16, u16, u32, Vec<u8>)], next_ptr: Option<u32>) -> usize {
            let n = e.len() + next_ptr.is_some() as usize;
            let mut data_at = at + 2 + n * 12 + 4;
            let mut head = Vec::new();
            let mut data = Vec::new();
            head.extend((n as u16).to_le_bytes());
            let mut all: Vec<(u16, u16, u32, Vec<u8>)> = e.to_vec();
            if let Some(p) = next_ptr {
                all.push((0x8769, 4, 1, p.to_le_bytes().to_vec()));
            }
            all.sort_by_key(|x| x.0);
            for (tag, typ, cnt, b) in all {
                head.extend(tag.to_le_bytes());
                head.extend(typ.to_le_bytes());
                head.extend(cnt.to_le_bytes());
                if b.len() <= 4 {
                    let mut v = b.clone();
                    v.resize(4, 0);
                    head.extend(v);
                } else {
                    head.extend((data_at as u32).to_le_bytes());
                    data_at += b.len();
                    data.extend(b);
                }
            }
            head.extend(0u32.to_le_bytes());
            out.extend(head);
            out.extend(data);
            out.len()
        }
        let mut out = b"II*\0\x08\0\0\0".to_vec();
        // Taille de l'IFD0 connue d'avance : on place l'IFD EXIF juste après.
        let mut probe = Vec::new();
        let end0 = ifd(&mut probe, 8, ifd0, Some(0)) + 8;
        ifd(&mut out, 8, ifd0, Some(end0 as u32));
        assert_eq!(out.len(), end0);
        ifd(&mut out, end0, exif_ifd, None);
        out
    }

    fn ascii(s: &str) -> (u32, Vec<u8>) {
        let mut b = s.as_bytes().to_vec();
        b.push(0);
        (b.len() as u32, b)
    }

    fn write(name: &str, b: &[u8]) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("planche_exif_{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join(name);
        std::fs::write(&p, b).unwrap();
        p
    }

    fn sample() -> Vec<u8> {
        let (mc, mk) = ascii("NIKON CORPORATION");
        let (oc, md) = ascii("NIKON Z 8");
        let (dc, dt) = ascii("2026:03:04 10:11:12");
        let (zc, zero) = ascii("0000:00:00 00:00:00");
        let mut rat = 250u32.to_le_bytes().to_vec();
        rat.extend(10u32.to_le_bytes());
        tiff(
            &[(0x010f, 2, mc, mk), (0x0110, 2, oc, md), (0x0132, 2, dc, dt)],
            &[
                (0x8827, 3, 1, 65535u16.to_le_bytes().to_vec()),
                (0x8830, 3, 1, 3u16.to_le_bytes().to_vec()),
                (0x8833, 4, 1, 102400u32.to_le_bytes().to_vec()),
                (0x9003, 2, zc, zero),
                (0x920a, 5, 1, rat),
            ],
        )
    }

    #[test]
    fn high_iso_and_unset_clock() {
        let p = write("hi.tif", &sample());
        let s = shot(&p);
        assert_eq!(s.camera.as_deref(), Some("NIKON Z 8"));
        assert_eq!(s.iso, Some(102400));
        assert_eq!(s.focal, Some(25.0));
        // DateTimeOriginal à zéro : ignorée, on prend la suivante.
        assert_eq!(s.taken.as_deref(), Some("2026-03-04 10:11:12"));
        assert!(info(&p).iter().any(|(k, v)| k == "ISO" && v == "102400"));
    }

    #[test]
    fn exposure_and_size_for_filters() {
        let r = |a: i32, b: i32| [a.to_le_bytes(), b.to_le_bytes()].concat();
        let (oc, md) = ascii("Test");
        let b = tiff(
            &[(0x0110, 2, oc, md), (0x0112, 3, 1, 6u16.to_le_bytes().to_vec())],
            &[
                (0x829a, 5, 1, r(1, 200)),
                (0x8822, 3, 1, 3u16.to_le_bytes().to_vec()),
                (0x9204, 10, 1, r(-2, 3)),
                (0x9207, 3, 1, 5u16.to_le_bytes().to_vec()),
                (0x9209, 3, 1, 16u16.to_le_bytes().to_vec()),
                (0xa002, 4, 1, 6000u32.to_le_bytes().to_vec()),
                (0xa003, 4, 1, 4000u32.to_le_bytes().to_vec()),
                (0xa402, 3, 1, 1u16.to_le_bytes().to_vec()),
                (0xa403, 3, 1, 0u16.to_le_bytes().to_vec()),
            ],
        );
        let p = write("expo.nef", &b);
        let s = shot(&p);
        assert_eq!((s.width, s.height), (Some(4000), Some(6000)), "prise en portrait");
        assert!((s.shutter_sec.unwrap() - 0.005).abs() < 1e-6 && (s.bias.unwrap() + 0.6667).abs() < 1e-3);
        assert_eq!((s.program, s.mode, s.metering), (Some("Priorité ouverture"), Some("Manuel"), Some("Matricielle")));
        assert_eq!((s.flash, s.wb, s.gps), (Some("Non déclenché"), Some("Auto"), false));
        // Tournée dans l'application : le XMP l'emporte.
        crate::xmp::set_orientation(&p, 1).unwrap();
        assert_eq!((shot(&p).width, shot(&p).height), (Some(6000), Some(4000)));
        // Une image ordinaire sans EXIF a quand même ses dimensions.
        let j = p.with_file_name("sans_exif.png");
        image::RgbImage::new(30, 20).save(&j).unwrap();
        assert_eq!((shot(&j).width, shot(&j).height), (Some(30), Some(20)));
        let _ = std::fs::remove_file(crate::xmp::sidecar(&p));
    }

    #[test]
    fn cr3_reads_cmt_boxes() {
        fn bx(t: &[u8], body: &[u8]) -> Vec<u8> {
            let mut v = ((body.len() + 8) as u32).to_be_bytes().to_vec();
            v.extend(t);
            v.extend(body);
            v
        }
        let (mc, mk) = ascii("Canon");
        let (oc, md) = ascii("Canon EOS R5");
        let cmt1 = tiff(&[(0x010f, 2, mc, mk), (0x0110, 2, oc, md)], &[]);
        // CMT2 : un IFD seul, avec les champs EXIF (ISO 800, date).
        let (dc, dt) = ascii("2026:05:06 07:08:09");
        let full = tiff(&[(0x8827, 3, 1, 800u16.to_le_bytes().to_vec()), (0x9003, 2, dc, dt)], &[]);
        let mut uuid = crate::preview::CMT_UUID.to_vec();
        uuid.extend(bx(b"CMT1", &cmt1));
        uuid.extend(bx(b"CMT2", &full));
        let mut f = bx(b"ftyp", b"crx \0\0\0\x01crx isom");
        f.extend(bx(b"moov", &bx(b"uuid", &uuid)));
        f.extend(bx(b"mdat", &[0u8; 64]));
        let s = shot(&write("a.cr3", &f));
        assert_eq!(s.camera.as_deref(), Some("Canon EOS R5"));
        assert_eq!(s.iso, Some(800));
        assert_eq!(s.taken.as_deref(), Some("2026-05-06 07:08:09"));
    }

    #[test]
    fn tiff_with_ifd_far_away_is_not_read_whole() {
        // IFD0 placé après 6 Mo de « pixels » (comme libtiff) : pas de lecture complète, pas de plantage.
        let mut b = b"II*\0".to_vec();
        b.extend(((6u32 << 20) + 8).to_le_bytes());
        b.resize((6 << 20) + 8, 0);
        b.extend(&sample()[8..]);
        let s = shot(&write("far.tif", &b));
        assert!(s.camera.is_none());
    }
}

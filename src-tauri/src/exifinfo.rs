//! Infos de prise de vue pour le panneau de droite.

use std::fs::File;
use std::io::{BufReader, Cursor};
use std::path::Path;

pub fn info(path: &Path) -> Vec<(String, String)> {
    // Pour les RAW au format TIFF, on ne lit que le début du fichier (les IFD y sont).
    let head = std::fs::File::open(path).ok().and_then(|f| {
        use std::io::Read;
        let mut b = Vec::new();
        f.take(4 << 20).read_to_end(&mut b).ok()?;
        Some(b)
    });
    let from_head = head.and_then(|b| {
        if b.starts_with(b"II") || b.starts_with(b"MM") {
            exif::Reader::new().read_raw(b).ok()
        } else {
            None
        }
    });
    let from_file = from_head.or_else(|| {
        File::open(path)
            .ok()
            .and_then(|f| exif::Reader::new().read_from_container(&mut BufReader::new(f)).ok())
    });
    let ex = from_file.or_else(|| {
        // RAF, CR3… : on lit les EXIF de l'aperçu intégré.
        crate::render::embedded(path, 0)
            .ok()
            .and_then(|(b, _, _)| exif::Reader::new().read_from_container(&mut Cursor::new(b)).ok())
    });
    let Some(ex) = ex else { return Vec::new() };
    let get = |t: exif::Tag| {
        ex.get_field(t, exif::In::PRIMARY)
            .map(|f| f.display_value().with_unit(&ex).to_string().trim_matches('"').trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let mut out = Vec::new();
    let make = get(exif::Tag::Make).unwrap_or_default();
    if let Some(model) = get(exif::Tag::Model) {
        let first = make.split_whitespace().next().unwrap_or("");
        let cam = if !first.is_empty() && model.to_lowercase().contains(&first.to_lowercase()) {
            model
        } else {
            format!("{make} {model}").trim().to_string()
        };
        out.push(("Appareil".into(), cam));
    }
    for (tag, label) in [
        (exif::Tag::LensModel, "Objectif"),
        (exif::Tag::DateTimeOriginal, "Prise de vue"),
        (exif::Tag::ExposureTime, "Vitesse"),
        (exif::Tag::FNumber, "Ouverture"),
        (exif::Tag::PhotographicSensitivity, "ISO"),
        (exif::Tag::FocalLength, "Focale"),
        (exif::Tag::ExposureBiasValue, "Correction"),
    ] {
        if let Some(v) = get(tag) {
            out.push((label.into(), v));
        }
    }
    out
}

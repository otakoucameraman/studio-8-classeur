//! Planche contact en PDF (comme Bridge, Lightroom Impression ou FastStone) :
//! une grille de vignettes avec nom, étoiles, titre, date et pied de page.
//! PDF 1.4 écrit à la main : polices standard Helvetica, images JPEG (/DCTDecode).

use crate::{render, scan};
use image::codecs::jpeg::{JpegDecoder, JpegEncoder};
use image::{ColorType, ImageDecoder};
use serde::Deserialize;
use std::fs;
use std::io::{BufWriter, Cursor, Write};
use std::path::{Path, PathBuf};

type R<T> = Result<T, String>;

fn s<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct ContactOpts {
    pub title: String,
    /// Nombre de colonnes, de 2 à 8.
    pub columns: u32,
    /// "A4", "A3" ou "Letter".
    pub page: String,
    pub landscape: bool,
    pub show_names: bool,
    pub show_rating: bool,
    pub footer: String,
}

impl Default for ContactOpts {
    fn default() -> Self {
        Self {
            title: "Planche contact".into(),
            columns: 4,
            page: "A4".into(),
            landscape: false,
            show_names: true,
            show_rating: true,
            footer: String::new(),
        }
    }
}

// ---------- texte : WinAnsi, échappement, largeurs ----------

/// Lettres accentuées écrites en deux morceaux (noms de fichiers venant d'un Mac).
fn compose(base: char, mark: char) -> Option<char> {
    const OUT: &str = "ÀÁÂÃÄÈÉÊËÌÍÎÏÒÓÔÕÖÙÚÛÜÇÑàáâãäèéêëìíîïòóôõöùúûüçñÿ";
    const BASE: &str = "AAAAAEEEEIIIIOOOOOUUUUCNaaaaaeeeeiiiiooooouuuucny";
    const MARK: &str = "GACTDGACDGACDGACTDGACDCTGACTDGACDGACDGACTDGACDCTD";
    let m = match mark {
        '\u{300}' => 'G',
        '\u{301}' => 'A',
        '\u{302}' => 'C',
        '\u{303}' => 'T',
        '\u{308}' => 'D',
        '\u{327}' => 'C',
        _ => return None,
    };
    // La cédille partage la lettre « C » avec l'accent circonflexe : seul « c » la porte.
    OUT.chars().zip(BASE.chars()).zip(MARK.chars()).find_map(|((o, b), k)| {
        let ced = mark == '\u{327}';
        (b == base && k == m && (ced == matches!(o, 'Ç' | 'ç'))).then_some(o)
    })
}

/// Unicode → octets WinAnsi (cp1252) ; inconnu → '?'.
fn winansi(t: &str) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut prev: Option<char> = None;
    for c in t.chars() {
        if ('\u{300}'..='\u{36f}').contains(&c) {
            if let Some(n) = prev.and_then(|p| compose(p, c)) {
                out.pop();
                out.push(n as u32 as u8);
                prev = None;
            }
            continue;
        }
        let b = match c as u32 {
            0x20..=0x7e | 0xa0..=0xff => c as u32 as u8,
            _ => match c {
                '€' => 0x80, '‚' => 0x82, 'ƒ' => 0x83, '„' => 0x84, '…' => 0x85, '†' => 0x86,
                '‡' => 0x87, 'ˆ' => 0x88, '‰' => 0x89, 'Š' => 0x8a, '‹' => 0x8b, 'Œ' => 0x8c,
                'Ž' => 0x8e, '‘' => 0x91, '’' => 0x92, '“' => 0x93, '”' => 0x94, '•' => 0x95,
                '–' => 0x96, '—' => 0x97, '˜' => 0x98, '™' => 0x99, 'š' => 0x9a, '›' => 0x9b,
                'œ' => 0x9c, 'ž' => 0x9e, 'Ÿ' => 0x9f, '\t' => b' ',
                _ => b'?',
            },
        };
        out.push(b);
        prev = Some(c);
    }
    out
}

/// Chaîne PDF littérale : ( ) \ échappés.
fn lit(b: &[u8]) -> Vec<u8> {
    let mut o = vec![b'('];
    for &c in b {
        if matches!(c, b'(' | b')' | b'\\') {
            o.push(b'\\');
        }
        o.push(c);
    }
    o.push(b')');
    o
}

/// Largeurs Helvetica (1/1000 em) pour 32..=126.
const HELV: [u16; 95] = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, // espace../
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, // 0..?
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, // @..O
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, // P.._
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, // `..o
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, // p..~
];

fn width(b: &[u8], size: f32, bold: bool) -> f32 {
    let w: u32 = b
        .iter()
        .map(|&c| match c {
            32..=126 => HELV[(c - 32) as usize] as u32,
            0x85 | 0x89 | 0x97 => 1000,
            0x95 | 0x96 => 556,
            0xc0..=0xc6 | 0xc8..=0xcb | 0xd2..=0xd6 | 0xd9..=0xdd => 700,
            0xc7 => 722,
            0xcc..=0xcf | 0xec..=0xef => 278,
            _ => 556,
        })
        .sum();
    w as f32 / 1000.0 * size * if bold { 1.07 } else { 1.0 }
}

/// Raccourcit au besoin avec « … » pour tenir dans `max` points.
fn fit(t: &str, max: f32, size: f32, bold: bool) -> Vec<u8> {
    let mut b = winansi(t);
    if width(&b, size, bold) <= max {
        return b;
    }
    while !b.is_empty() && width(&b, size, bold) + width(&[0x85], size, bold) > max {
        b.pop();
    }
    b.push(0x85);
    b
}

fn text(c: &mut Vec<u8>, font: &str, size: f32, x: f32, y: f32, b: &[u8]) {
    c.extend_from_slice(format!("BT /{font} {size:.2} Tf {x:.2} {y:.2} Td ").as_bytes());
    c.extend_from_slice(&lit(b));
    c.extend_from_slice(b" Tj ET\n");
}

/// Étoile à cinq branches (Helvetica n'a pas de ★).
fn star(c: &mut Vec<u8>, cx: f32, cy: f32, r: f32, filled: bool) {
    for i in 0..10 {
        let a = std::f32::consts::PI / 2.0 + i as f32 * std::f32::consts::PI / 5.0;
        let rr = if i % 2 == 0 { r } else { r * 0.42 };
        let op = if i == 0 { "m" } else { "l" };
        c.extend_from_slice(format!("{:.2} {:.2} {op} ", cx + rr * a.cos(), cy + rr * a.sin()).as_bytes());
    }
    c.extend_from_slice(if filled { b"h 0.15 g f\n" } else { b"h 0.6 G 0.4 w S\n" });
}

/// Date du jour, JJ/MM/AAAA (heure universelle, celle d'Abidjan).
fn today() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let z = secs.div_euclid(86400) + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{d:02}/{m:02}/{y}")
}

// ---------- images ----------

struct Img {
    jpeg: Vec<u8>,
    w: u32,
    h: u32,
}

fn encode(img: &image::DynamicImage) -> R<Vec<u8>> {
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, 80).encode_image(&img.to_rgb8()).map_err(s)?;
    Ok(out)
}

/// JPEG RVB prêt pour /DCTDecode ; tout autre JPEG (gris, CMJN) est réencodé.
fn as_rgb_jpeg(b: Vec<u8>) -> R<Img> {
    let d = JpegDecoder::new(Cursor::new(&b)).map_err(s)?;
    let (w, h) = d.dimensions();
    if d.color_type() == ColorType::Rgb8 {
        return Ok(Img { jpeg: b, w, h });
    }
    let img = image::load_from_memory(&b).map_err(s)?;
    Ok(Img { jpeg: encode(&img)?, w, h })
}

fn picture(path: &Path, edge: u32) -> R<Img> {
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let video = scan::kind_of(&ext) == Some("video");
    if video || edge <= render::THUMB_EDGE {
        // Vignette du cache (ou fabriquée), y compris pour les vidéos.
        if let Ok((b, _)) = render::render(render::Kind::Thumb, path) {
            if let Ok(i) = as_rgb_jpeg(b) {
                return Ok(i);
            }
        }
        if video {
            return Err("vidéo sans vignette".into());
        }
    }
    let img = render::load(path, edge)?;
    let img = if img.width().max(img.height()) > edge { img.thumbnail(edge, edge) } else { img };
    as_rgb_jpeg(encode(&img)?)
}

// ---------- fichier ----------

/// Chemin libre : jamais d'écrasement, « nom (2).pdf », « nom (3).pdf »…
fn free_path(dest: &str, title: &str) -> R<PathBuf> {
    let d = PathBuf::from(dest);
    let is_pdf = d.extension().map(|e| e.eq_ignore_ascii_case("pdf")).unwrap_or(false);
    let (dir, stem) = if is_pdf && !d.is_dir() {
        (d.parent().map(Path::to_path_buf).unwrap_or_default(), d.file_stem().unwrap_or_default().to_string_lossy().into_owned())
    } else {
        let clean: String = title.chars().map(|c| if r#"\/:*?"<>|"#.contains(c) || c.is_control() { '-' } else { c }).collect();
        let clean = clean.trim().trim_matches('.').to_string();
        (d, if clean.is_empty() { "Planche contact".into() } else { clean })
    };
    let dir = if dir.as_os_str().is_empty() { PathBuf::from(".") } else { dir };
    if !dir.is_dir() {
        return Err(format!("Dossier introuvable : {}", dir.display()));
    }
    let mut p = dir.join(format!("{stem}.pdf"));
    let mut n = 2;
    while p.exists() {
        p = dir.join(format!("{stem} ({n}).pdf"));
        n += 1;
    }
    Ok(p)
}

struct Out<W: Write> {
    w: W,
    pos: usize,
    offs: Vec<usize>,
}

impl<W: Write> Out<W> {
    fn raw(&mut self, b: &[u8]) -> R<()> {
        self.w.write_all(b).map_err(s)?;
        self.pos += b.len();
        Ok(())
    }
    fn obj(&mut self, id: usize, body: &[u8]) -> R<()> {
        self.offs[id] = self.pos;
        self.raw(format!("{id} 0 obj\n").as_bytes())?;
        self.raw(body)?;
        self.raw(b"\nendobj\n")
    }
    fn stream(&mut self, id: usize, dict: &str, data: &[u8]) -> R<()> {
        let mut b = format!("<< {dict} /Length {} >>\nstream\n", data.len()).into_bytes();
        b.extend_from_slice(data);
        b.extend_from_slice(b"\nendstream");
        self.obj(id, &b)
    }
}

fn utf16_hex(t: &str) -> String {
    let mut o = String::from("<FEFF");
    for u in t.encode_utf16() {
        o.push_str(&format!("{u:04X}"));
    }
    o.push('>');
    o
}

// ---------- planche ----------

/// Écrit la planche contact et rend le chemin du PDF créé (jamais d'écrasement).
/// `dest` : un dossier (nom tiré du titre) ou un chemin se terminant par .pdf.
pub fn contact_sheet(paths: &[String], dest: &str, opts: &ContactOpts, progress: impl Fn(usize, usize)) -> Result<String, String> {
    if paths.is_empty() {
        return Err("Aucune image à mettre sur la planche.".into());
    }
    let cols = opts.columns.clamp(2, 8) as usize;
    let (mut pw, mut ph) = match opts.page.to_ascii_uppercase().as_str() {
        "A3" => (841.89, 1190.55),
        "LETTER" => (612.0, 792.0),
        _ => (595.28, 841.89),
    };
    if opts.landscape {
        std::mem::swap(&mut pw, &mut ph);
    }
    let pw: f32 = pw;
    let ph: f32 = ph;

    // Mise en page : marges, bandeau du haut, pied de page, grille.
    let m = 36.0;
    let head = 30.0;
    let foot = 22.0;
    let gap = 8.0;
    let gx = m;
    let gw = pw - 2.0 * m;
    let gtop = ph - m - head;
    let gbot = m + foot;
    let gh = gtop - gbot;
    let cw = gw / cols as f32;
    let name_sz = (cw / 16.0).clamp(6.0, 9.0);
    let cap = if opts.show_names { name_sz + 5.0 } else { 0.0 } + if opts.show_rating { 10.0 } else { 0.0 };
    let box_w = cw - gap;
    let rows = (((gh / (box_w + cap + gap)).floor()) as usize).max(1);
    let chh = gh / rows as f32;
    let box_h = (chh - cap - gap).max(10.0);
    let per = rows * cols;
    let n = paths.len();
    let pages = n.div_ceil(per);
    // Environ 150 dpi à l'impression.
    let edge = ((box_w.max(box_h) * 150.0 / 72.0) as u32).clamp(render::THUMB_EDGE, 1600);

    let out = free_path(dest, &opts.title)?;
    // .tmp propre à cette planche : deux planches lancées en même temps avec le même titre
    // ne s'écrivent jamais dans le même fichier.
    let stem = out.file_stem().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default();
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let tmp = out.with_file_name(format!(".{stem}.{}-{nanos}.pdf.tmp", std::process::id()));
    let file = fs::OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(s)?;

    // Numéros : 1 catalogue, 2 pages, 3 infos, 4-5 polices, puis images, puis pages + contenus.
    let img0 = 6;
    let page0 = img0 + n;
    let total = page0 + 2 * pages;
    let mut o = Out { w: BufWriter::new(file), pos: 0, offs: vec![0; total] };

    let res = (|| -> R<()> {
        o.raw(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")?;
        let mut dims: Vec<Option<(u32, u32)>> = Vec::with_capacity(n);
        for (i, p) in paths.iter().enumerate() {
            let id = img0 + i;
            match picture(Path::new(p), edge) {
                Ok(im) => {
                    let d = format!("/Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", im.w, im.h);
                    o.stream(id, &d, &im.jpeg)?;
                    dims.push(Some((im.w, im.h)));
                }
                Err(_) => {
                    o.obj(id, b"null")?;
                    dims.push(None);
                }
            }
            progress(i + 1, n);
        }

        let date = winansi(&today());
        let footer = winansi(&opts.footer);
        let mut kids = String::new();
        for pg in 0..pages {
            let pid = page0 + 2 * pg;
            let cid = pid + 1;
            kids.push_str(&format!("{pid} 0 R "));
            let mut c: Vec<u8> = Vec::new();
            // Bandeau : titre à gauche, date à droite, filet.
            let tw = pw - 2.0 * m - width(&date, 9.0, false) - 12.0;
            text(&mut c, "F2", 14.0, m, ph - m - 14.0, &fit(&opts.title, tw, 14.0, true));
            text(&mut c, "F1", 9.0, pw - m - width(&date, 9.0, false), ph - m - 12.0, &date);
            c.extend_from_slice(format!("0.7 G 0.5 w {m:.2} {:.2} m {:.2} {:.2} l S\n", ph - m - 22.0, pw - m, ph - m - 22.0).as_bytes());
            // Pied : texte libre à gauche, « Page n / N » à droite.
            let pn = winansi(&format!("Page {} / {}", pg + 1, pages));
            c.extend_from_slice(b"0.35 g\n");
            text(&mut c, "F1", 8.0, pw - m - width(&pn, 8.0, false), m, &pn);
            if !footer.is_empty() {
                text(&mut c, "F1", 8.0, m, m, &fit(&opts.footer, pw - 2.0 * m - width(&pn, 8.0, false) - 20.0, 8.0, false));
            }
            c.extend_from_slice(b"0 g\n");

            for k in 0..per {
                let i = pg * per + k;
                if i >= n {
                    break;
                }
                let (r, col) = (k / cols, k % cols);
                let cx = gx + col as f32 * cw + gap / 2.0;
                let top = gtop - r as f32 * chh - gap / 2.0;
                let by = top - box_h;
                let p = Path::new(&paths[i]);
                let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                let video = scan::kind_of(&ext) == Some("video");
                match dims[i] {
                    Some((w, h)) => {
                        let sc = (box_w / w as f32).min(box_h / h as f32);
                        let (dw, dh) = (w as f32 * sc, h as f32 * sc);
                        let (x, y) = (cx + (box_w - dw) / 2.0, by + (box_h - dh) / 2.0);
                        c.extend_from_slice(format!("q {dw:.2} 0 0 {dh:.2} {x:.2} {y:.2} cm /Im{} Do Q\n", img0 + i).as_bytes());
                        c.extend_from_slice(format!("0.8 G 0.3 w {x:.2} {y:.2} {dw:.2} {dh:.2} re S\n").as_bytes());
                        if video {
                            let (mx, my, t) = (x + dw / 2.0, y + dh / 2.0, (dw.min(dh) / 8.0).clamp(5.0, 16.0));
                            c.extend_from_slice(format!("q 1 g {:.2} {:.2} m {:.2} {:.2} l {:.2} {:.2} l h f Q\n", mx - t * 0.6, my - t, mx - t * 0.6, my + t, mx + t, my).as_bytes());
                        }
                    }
                    None => {
                        // Gris avec la mention, à défaut d'image.
                        let (bw, bh) = (box_w, box_h.min(box_w * 0.75));
                        let y = by + (box_h - bh) / 2.0;
                        c.extend_from_slice(format!("0.88 g {cx:.2} {y:.2} {bw:.2} {bh:.2} re f 0.45 g\n").as_bytes());
                        let lab = winansi(if video { "Vidéo" } else { "Aperçu indisponible" });
                        let sz = 8.0;
                        text(&mut c, "F1", sz, cx + (bw - width(&lab, sz, false)).max(0.0) / 2.0, y + bh / 2.0 - sz / 3.0, &lab);
                        c.extend_from_slice(b"0 g\n");
                    }
                }
                // Légende : nom puis étoiles.
                let mut ly = by - gap / 2.0;
                if opts.show_names {
                    ly -= name_sz;
                    let name = p.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
                    let b = fit(&name, box_w, name_sz, false);
                    text(&mut c, "F1", name_sz, cx + (box_w - width(&b, name_sz, false)).max(0.0) / 2.0, ly, &b);
                    ly -= 4.0;
                }
                if opts.show_rating {
                    let rating = crate::captureone::meta(p).rating;
                    if rating < 0 {
                        let b = winansi("Rejetée");
                        text(&mut c, "F1", 7.0, cx + (box_w - width(&b, 7.0, false)) / 2.0, ly - 7.0, &b);
                    } else if rating > 0 {
                        let rr = 3.4;
                        let x0 = cx + box_w / 2.0 - 4.0 * rr * 1.1;
                        for st in 0..5 {
                            star(&mut c, x0 + st as f32 * rr * 2.2, ly - rr - 1.0, rr, st < rating as usize);
                        }
                        c.extend_from_slice(b"0 g 0 G\n");
                    }
                }
            }

            o.stream(cid, "", &c)?;
            let xo: String = (0..per)
                .map(|k| pg * per + k)
                .filter(|&i| i < n && dims[i].is_some())
                .map(|i| format!("/Im{} {} 0 R ", img0 + i, img0 + i))
                .collect();
            let page = format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {pw:.2} {ph:.2}] /Contents {cid} 0 R /Resources << /ProcSet [/PDF /Text /ImageC] /Font << /F1 4 0 R /F2 5 0 R >> /XObject << {xo}>> >> >>"
            );
            o.obj(pid, page.as_bytes())?;
        }

        o.obj(1, b"<< /Type /Catalog /Pages 2 0 R >>")?;
        o.obj(2, format!("<< /Type /Pages /Kids [{kids}] /Count {pages} >>").as_bytes())?;
        o.obj(3, format!("<< /Title {} /Producer {} /Creator {} >>", utf16_hex(&opts.title), utf16_hex("Studio 8 Sélection"), utf16_hex("Studio 8 Sélection")).as_bytes())?;
        o.obj(4, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")?;
        o.obj(5, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")?;

        let xref = o.pos;
        let mut x = format!("xref\n0 {total}\n0000000000 65535 f \n");
        for id in 1..total {
            x.push_str(&format!("{:010} 00000 n \n", o.offs[id]));
        }
        x.push_str(&format!("trailer\n<< /Size {total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n{xref}\n%%EOF\n"));
        o.raw(x.as_bytes())?;
        o.w.flush().map_err(s)
    })();
    drop(o);
    if let Err(e) = res {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    // Dernière vérification juste avant de nommer le fichier : jamais d'écrasement.
    let out = if out.exists() { free_path(&out.to_string_lossy(), &opts.title)? } else { out };
    fs::rename(&tmp, &out).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        s(e)
    })?;
    Ok(out.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accents_et_echappement() {
        assert_eq!(winansi("éèàçôÉ€"), vec![0xe9, 0xe8, 0xe0, 0xe7, 0xf4, 0xc9, 0x80]);
        assert_eq!(winansi("e\u{301}c\u{327}A\u{300}"), vec![0xe9, 0xe7, 0xc0]);
        assert_eq!(winansi("a★b"), b"a?b".to_vec());
        assert_eq!(lit(b"a(b)\\"), b"(a\\(b\\)\\\\)".to_vec());
        let f = fit("un_tres_long_nom_de_fichier_DSC_0001.NEF", 60.0, 8.0, false);
        assert_eq!(*f.last().unwrap(), 0x85);
        assert!(width(&f, 8.0, false) <= 60.0);
    }

    #[test]
    fn planche_pdf_valide() {
        let dir = std::env::temp_dir().join(format!("planche-contact-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let mut paths = Vec::new();
        // Une couleur en JPEG, une en PNG, une en gris (réencodée en RVB).
        let a = dir.join("Été à Abidjan (1).jpg");
        image::DynamicImage::ImageRgb8(image::RgbImage::from_fn(60, 40, |x, y| image::Rgb([x as u8 * 4, y as u8 * 6, 120]))).save(&a).unwrap();
        let b = dir.join("b.png");
        image::DynamicImage::ImageRgb8(image::RgbImage::from_fn(30, 50, |x, _| image::Rgb([200, x as u8 * 8, 40]))).save(&b).unwrap();
        let g = dir.join("gris.jpg");
        image::DynamicImage::ImageLuma8(image::GrayImage::from_fn(40, 40, |x, y| image::Luma([((x + y) * 3) as u8]))).save(&g).unwrap();
        fs::write(dir.join("Été à Abidjan (1).xmp"), "<x:xmpmeta><rdf:RDF><rdf:Description xmp:Rating=\"4\"/></rdf:RDF></x:xmpmeta>").unwrap();
        fs::write(dir.join("clip.mp4"), b"pas une vraie video").unwrap();
        for p in [&a, &b, &g, &dir.join("clip.mp4"), &a] {
            paths.push(p.to_string_lossy().into_owned());
        }
        let opts = ContactOpts { title: "Mariage — Koné & Diallo (été)".into(), columns: 2, footer: "© Sixtine Studio 8".into(), ..Default::default() };
        let count = std::cell::Cell::new(0);
        let out = contact_sheet(&paths, &dir.to_string_lossy(), &opts, |i, n| {
            assert_eq!(n, 5);
            count.set(i);
        })
        .unwrap();
        assert_eq!(count.get(), 5);
        let pdf = fs::read(&out).unwrap();
        assert!(pdf.starts_with(b"%PDF-1.4"));
        assert!(pdf.ends_with(b"%%EOF\n"));
        // 2 colonnes x 2 rangées sur A4 portrait → 5 vignettes = 2 pages.
        let has = |pat: &[u8]| pdf.windows(pat.len()).filter(|w| *w == pat).count();
        assert_eq!(has(b"/Type /Page "), 2);
        assert_eq!(has(b"/Count 2 "), 1);
        assert_eq!(has(b"/Subtype /Image"), 4);
        assert_eq!(has(b"\xa9 Sixtine"), 2, "© en WinAnsi");
        // Chaque entrée de la table xref pointe sur « n 0 obj » (travail sur les octets).
        let at = |off: usize, pat: &[u8]| pdf[off..].starts_with(pat);
        let sx = pdf.windows(10).rposition(|w| w == b"startxref\n").unwrap();
        let tail = String::from_utf8_lossy(&pdf[sx + 10..]).into_owned();
        let xoff: usize = tail.lines().next().unwrap().trim().parse().unwrap();
        assert!(at(xoff, b"xref\n"));
        let table = String::from_utf8_lossy(&pdf[xoff..sx]).into_owned();
        let mut lines = table.lines().skip(1);
        let size: usize = lines.next().unwrap().split(' ').nth(1).unwrap().parse().unwrap();
        lines.next();
        for id in 1..size {
            let off: usize = lines.next().unwrap()[..10].parse().unwrap();
            assert!(at(off, format!("{id} 0 obj").as_bytes()), "objet {id}");
        }
        // Jamais d'écrasement : la seconde planche prend « (2) ».
        let out2 = contact_sheet(&paths[..1], &dir.to_string_lossy(), &opts, |_, _| {}).unwrap();
        assert_ne!(out, out2);
        assert!(out2.ends_with(" (2).pdf"));
        if let Ok(keep) = std::env::var("PLANCHE_CONTACT_KEEP") {
            fs::copy(&out, keep).unwrap();
        }
        let _ = fs::remove_dir_all(&dir);
    }
}

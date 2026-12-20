//! Extraction des aperçus JPEG intégrés aux fichiers RAW.
//!
//! C'est ce qui rend l'affichage instantané : au lieu de développer le RAW,
//! on lit le JPEG que l'appareil a déjà placé dans le fichier.
//! Formats gérés : NEF/NRW, ARW, CR2, DNG, ORF, RW2, PEF, SRW… (structure TIFF),
//! CR3 (ISO BMFF), RAF (Fuji), PSD (vignette), et un balayage de secours.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

pub struct Src {
    f: File,
    pub len: u64,
}

impl Src {
    pub fn open(p: &Path) -> io::Result<Self> {
        let f = File::open(p)?;
        let len = f.metadata()?.len();
        Ok(Src { f, len })
    }

    /// Lit `n` octets à partir de `off` (moins si la fin du fichier est atteinte).
    pub fn bytes(&mut self, off: u64, n: usize) -> io::Result<Vec<u8>> {
        if off >= self.len {
            return Ok(Vec::new());
        }
        let n = n.min((self.len - off) as usize);
        let mut v = vec![0; n];
        self.f.seek(SeekFrom::Start(off))?;
        self.f.read_exact(&mut v)?;
        Ok(v)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Jpeg {
    pub off: u64,
    pub len: u64,
    pub w: u32,
    pub h: u32,
}

#[derive(Default, Debug)]
pub struct Embedded {
    pub jpegs: Vec<Jpeg>,
    /// Orientation EXIF lue dans le RAW (0 = inconnue).
    pub orientation: u8,
    /// Date de prise de vue « AAAA:MM:JJ HH:MM:SS » (DateTimeOriginal, sinon DateTime).
    pub datetime: Option<String>,
    datetime_fallback: Option<String>,
}

impl Embedded {
    /// Le plus petit aperçu dont le grand côté atteint `min_edge`, sinon le plus grand.
    /// `min_edge == 0` : le plus grand.
    pub fn pick(&self, min_edge: u32) -> Option<Jpeg> {
        let mut v = self.jpegs.clone();
        v.sort_by_key(|j| j.w as u64 * j.h as u64);
        if min_edge == 0 {
            return v.last().copied();
        }
        v.iter()
            .find(|j| j.w.max(j.h) >= min_edge)
            .or(v.last())
            .copied()
    }

    fn add(&mut self, j: Jpeg) {
        if !self.jpegs.iter().any(|k| k.off == j.off) {
            self.jpegs.push(j);
        }
    }
}

pub fn analyze(path: &Path) -> io::Result<(Src, Embedded)> {
    let mut s = Src::open(path)?;
    let mut e = Embedded::default();
    let head = s.bytes(0, 64)?;
    if head.len() < 16 {
        return Ok((s, e));
    }
    if head.starts_with(b"FUJIFILM") {
        raf(&mut s, &mut e);
    } else if &head[4..8] == b"ftyp" {
        cr3(&mut s, &mut e);
    } else if head.starts_with(b"8BPS") {
        psd(&mut s, &mut e);
        e.orientation = 1;
    } else if head.starts_with(b"II") || head.starts_with(b"MM") {
        tiff(&mut s, 0, &mut e, true);
    }
    if e.jpegs.is_empty() {
        let end = s.len.min(64 << 20);
        scan(&mut s, 0, end, &mut e);
    }
    Ok((s, e))
}

/// Date de prise de vue sans lire tout le fichier (quelques Ko seulement).
pub fn capture_time(path: &Path) -> Option<String> {
    let mut s = Src::open(path).ok()?;
    let head = s.bytes(0, 16).ok()?;
    if head.len() < 12 {
        return None;
    }
    let mut e = Embedded::default();
    if head.starts_with(b"II") || head.starts_with(b"MM") {
        tiff(&mut s, 0, &mut e, false);
    } else if &head[4..8] == b"ftyp" && &head[8..12] == b"crx " {
        cr3(&mut s, &mut e);
    } else if head.starts_with(b"FUJIFILM") {
        let h = s.bytes(84, 4).ok()?;
        let o = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as u64;
        let b = s.bytes(o, 256 << 10).ok()?;
        return jpeg_datetime(&b);
    } else if head.starts_with(&[0xFF, 0xD8]) {
        let b = s.bytes(0, 256 << 10).ok()?;
        return jpeg_datetime(&b);
    }
    e.datetime.or(e.datetime_fallback)
}

fn jpeg_datetime(b: &[u8]) -> Option<String> {
    let ex = exif::Reader::new().read_from_container(&mut std::io::Cursor::new(b)).ok()?;
    let f = ex
        .get_field(exif::Tag::DateTimeOriginal, exif::In::PRIMARY)
        .or_else(|| ex.get_field(exif::Tag::DateTime, exif::In::PRIMARY))?;
    match &f.value {
        exif::Value::Ascii(v) => v.first().map(|x| String::from_utf8_lossy(x).into_owned()),
        _ => None,
    }
}

pub fn read_jpeg(s: &mut Src, j: &Jpeg) -> io::Result<Vec<u8>> {
    s.bytes(j.off, j.len as usize)
}

/// Vérifie qu'un JPEG lisible par un navigateur (baseline ou progressif) commence à `off`
/// et renvoie ses dimensions et sa longueur.
fn probe(s: &mut Src, off: u64, hint: Option<u64>) -> Option<Jpeg> {
    let h = s.bytes(off, 4).ok()?;
    if h.len() < 4 || h[0] != 0xFF || h[1] != 0xD8 || h[2] != 0xFF {
        return None;
    }
    let mut p = off + 2;
    let (mut w, mut ht) = (0u32, 0u32);
    for _ in 0..64 {
        let m = s.bytes(p, 4).ok()?;
        if m.len() < 4 || m[0] != 0xFF {
            return None;
        }
        let mk = m[1];
        if mk == 0xFF {
            p += 1;
            continue;
        }
        if mk == 0xD8 || mk == 0x01 || (0xD0..=0xD7).contains(&mk) {
            p += 2;
            continue;
        }
        let seglen = u16::from_be_bytes([m[2], m[3]]) as u64;
        if seglen < 2 {
            return None;
        }
        match mk {
            0xC0 | 0xC1 | 0xC2 => {
                let d = s.bytes(p + 5, 4).ok()?;
                if d.len() < 4 {
                    return None;
                }
                ht = u16::from_be_bytes([d[0], d[1]]) as u32;
                w = u16::from_be_bytes([d[2], d[3]]) as u32;
            }
            // Sans perte / arithmétique : ce sont les données RAW, pas un aperçu.
            0xC3 | 0xC5 | 0xC6 | 0xC7 | 0xC9 | 0xCA | 0xCB | 0xCD | 0xCE | 0xCF => return None,
            0xDA => {
                if w == 0 || ht == 0 {
                    return None;
                }
                let data_start = p + 2 + seglen;
                let len = match hint {
                    Some(l) if off + l > data_start && off + l <= s.len => l,
                    _ => find_eoi(s, data_start)? + 2 - off,
                };
                return Some(Jpeg { off, len, w, h: ht });
            }
            0xD9 => return None,
            _ => {}
        }
        p += 2 + seglen;
    }
    None
}

/// Cherche le marqueur de fin FFD9 (dans les données compressées, FF est toujours
/// suivi de 00 ou d'un RSTn, donc FFD9 est forcément la fin).
fn find_eoi(s: &mut Src, from: u64) -> Option<u64> {
    const CH: usize = 1 << 20;
    let mut pos = from;
    while pos < from + (96 << 20) {
        let chunk = s.bytes(pos, CH).ok()?;
        if chunk.len() < 2 {
            return None;
        }
        let mut i = 0;
        while let Some(k) = memchr::memchr(0xFF, &chunk[i..]) {
            let j = i + k;
            if j + 1 >= chunk.len() {
                break;
            }
            if chunk[j + 1] == 0xD9 {
                return Some(pos + j as u64);
            }
            i = j + 1;
        }
        if chunk.len() < CH {
            return None;
        }
        pos += chunk.len() as u64 - 1;
    }
    None
}

/// Parcourt une structure TIFF (IFD0, IFD suivants, SubIFD) à la recherche d'aperçus.
fn tiff(s: &mut Src, base: u64, e: &mut Embedded, find_previews: bool) -> Option<()> {
    let h = s.bytes(base, 8).ok()?;
    if h.len() < 8 {
        return None;
    }
    let le = &h[0..2] == b"II";
    if !le && &h[0..2] != b"MM" {
        return None;
    }
    let rd16 = |b: &[u8]| {
        if le {
            u16::from_le_bytes([b[0], b[1]])
        } else {
            u16::from_be_bytes([b[0], b[1]])
        }
    };
    let rd32 = |b: &[u8]| {
        if le {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        }
    };
    let mut queue = vec![(rd32(&h[4..8]) as u64, true)];
    let mut seen: Vec<u64> = Vec::new();
    while let Some((ifd, is0)) = queue.pop() {
        if ifd == 0 || seen.contains(&ifd) || seen.len() > 40 {
            continue;
        }
        seen.push(ifd);
        let Ok(nb) = s.bytes(base + ifd, 2) else { continue };
        if nb.len() < 2 {
            continue;
        }
        let n = rd16(&nb) as usize;
        if n == 0 || n > 2000 {
            continue;
        }
        let Ok(ent) = s.bytes(base + ifd + 2, n * 12 + 4) else { continue };
        if ent.len() < n * 12 {
            continue;
        }
        let (mut jo, mut jl, mut comp, mut so, mut sb) = (None, None, 0, None, None);
        for i in 0..n {
            let t = &ent[i * 12..i * 12 + 12];
            let tag = rd16(&t[0..2]);
            let typ = rd16(&t[2..4]);
            let cnt = rd32(&t[4..8]);
            let v = &t[8..12];
            let val = if typ == 3 { rd16(v) as u32 } else { rd32(v) };
            match tag {
                0x0112 if is0 && e.orientation == 0 => e.orientation = val as u8,
                0x8769 => queue.push((val as u64, false)),
                0x9003 | 0x0132 if typ == 2 && cnt >= 19 => {
                    if let Ok(b) = s.bytes(base + val as u64, 19) {
                        let d = String::from_utf8_lossy(&b).into_owned();
                        if d.len() == 19 && d.as_bytes()[4] == b':' {
                            if tag == 0x9003 {
                                e.datetime.get_or_insert(d);
                            } else {
                                e.datetime_fallback.get_or_insert(d);
                            }
                        }
                    }
                }
                0x0201 => jo = Some(val),
                0x0202 => jl = Some(val),
                0x0103 => comp = val,
                0x0111 if cnt == 1 => so = Some(val),
                0x0117 if cnt == 1 => sb = Some(val),
                // Panasonic RW2 : JpgFromRaw
                0x002E if typ == 7 && cnt > 100 && find_previews => {
                    if let Some(j) = probe(s, base + rd32(v) as u64, Some(cnt as u64)) {
                        e.add(j);
                    }
                }
                0x014A => {
                    if cnt == 1 {
                        queue.push((val as u64, false));
                    } else if cnt < 16 {
                        if let Ok(b) = s.bytes(base + val as u64, cnt as usize * 4) {
                            for k in 0..b.len() / 4 {
                                queue.push((rd32(&b[k * 4..k * 4 + 4]) as u64, false));
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        if find_previews {
            if let (Some(o), Some(l)) = (jo, jl) {
                if l > 0 {
                    if let Some(j) = probe(s, base + o as u64, Some(l as u64)) {
                        e.add(j);
                    }
                }
            }
            if comp == 6 || comp == 7 {
                if let (Some(o), Some(l)) = (so, sb) {
                    if let Some(j) = probe(s, base + o as u64, Some(l as u64)) {
                        e.add(j);
                    }
                }
            }
        }
        if ent.len() >= n * 12 + 4 {
            queue.push((rd32(&ent[n * 12..n * 12 + 4]) as u64, false));
        }
    }
    Some(())
}

fn raf(s: &mut Src, e: &mut Embedded) -> Option<()> {
    let h = s.bytes(84, 8).ok()?;
    if h.len() < 8 {
        return None;
    }
    let o = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as u64;
    let l = u32::from_be_bytes([h[4], h[5], h[6], h[7]]) as u64;
    if let Some(j) = probe(s, o, Some(l)) {
        e.add(j);
    }
    Some(())
}

const PRVW_UUID: [u8; 16] = [
    0xea, 0xf4, 0x2b, 0x5e, 0x1c, 0x98, 0x4b, 0x88, 0xb9, 0xfb, 0xb7, 0xdc, 0x40, 0x6e, 0x4d, 0x16,
];
pub(crate) const CMT_UUID: [u8; 16] = [
    0x85, 0xc0, 0xb6, 0x87, 0x82, 0x0f, 0x11, 0xe0, 0x81, 0x11, 0xf4, 0xce, 0x46, 0x2b, 0x6a, 0x48,
];

/// Boîtes ISO BMFF entre `start` et `end` : (type, début du contenu, fin).
pub(crate) fn boxes(s: &mut Src, start: u64, end: u64) -> Vec<([u8; 4], u64, u64)> {
    let mut out = Vec::new();
    let mut p = start;
    while p + 8 <= end && out.len() < 256 {
        let Ok(h) = s.bytes(p, 16) else { break };
        if h.len() < 8 {
            break;
        }
        let mut size = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as u64;
        let typ = [h[4], h[5], h[6], h[7]];
        let mut hl = 8;
        if size == 1 {
            if h.len() < 16 {
                break;
            }
            size = u64::from_be_bytes(h[8..16].try_into().unwrap());
            hl = 16;
        } else if size == 0 {
            size = end - p;
        }
        if size < hl {
            break;
        }
        out.push((typ, p + hl, p.saturating_add(size).min(end)));
        p = p.saturating_add(size);
    }
    out
}

/// Canon CR3 : l'aperçu 1620 px est dans la boîte PRVW, l'orientation dans CMT1.
fn cr3(s: &mut Src, e: &mut Embedded) {
    let len = s.len;
    for (t, c, end) in boxes(s, 0, len) {
        if &t == b"uuid" {
            if s.bytes(c, 16).ok().as_deref() == Some(&PRVW_UUID[..]) {
                scan(s, c + 16, end, e);
            }
        } else if &t == b"moov" {
            for (t2, c2, end2) in boxes(s, c, end) {
                if &t2 == b"uuid" && s.bytes(c2, 16).ok().as_deref() == Some(&CMT_UUID[..]) {
                    for (t3, c3, _) in boxes(s, c2 + 16, end2) {
                        if &t3 == b"CMT1" || &t3 == b"CMT2" {
                            tiff(s, c3, e, false);
                        }
                    }
                }
            }
        }
    }
}

/// Photoshop : vignette JPEG des ressources d'image (1036 / 1033).
fn psd(s: &mut Src, e: &mut Embedded) -> Option<()> {
    let be32 = |b: &[u8]| u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as u64;
    let h = s.bytes(26, 4).ok()?;
    let rs = 30 + be32(&h);
    let l = be32(&s.bytes(rs, 4).ok()?);
    let end = rs + 4 + l;
    let mut p = rs + 4;
    while p + 12 < end {
        let b = s.bytes(p, 8).ok()?;
        if b.len() < 8 || &b[0..4] != b"8BIM" {
            break;
        }
        let id = u16::from_be_bytes([b[4], b[5]]);
        let nl = b[6] as u64;
        let q = p + 6 + ((nl + 2) & !1);
        let size = be32(&s.bytes(q, 4).ok()?);
        let data = q + 4;
        if (id == 0x040C || id == 0x0409) && size > 28 {
            if let Some(j) = probe(s, data + 28, Some(size - 28)) {
                e.add(j);
            }
        }
        p = data + ((size + 1) & !1);
    }
    Some(())
}

/// Balayage de secours : cherche tous les JPEG valides dans une plage d'octets.
fn scan(s: &mut Src, start: u64, end: u64, e: &mut Embedded) {
    const CH: usize = 4 << 20;
    let mut pos = start;
    while pos < end {
        let n = ((end - pos) as usize).min(CH);
        let Ok(buf) = s.bytes(pos, n) else { return };
        if buf.len() < 3 {
            return;
        }
        let mut i = 0;
        let mut jumped = None;
        while let Some(k) = memchr::memchr(0xFF, &buf[i..]) {
            let j = i + k;
            if j + 2 >= buf.len() {
                break;
            }
            if buf[j + 1] == 0xD8 && buf[j + 2] == 0xFF {
                if let Some(jp) = probe(s, pos + j as u64, None) {
                    let jend = jp.off + jp.len;
                    e.add(jp);
                    if jend >= pos + buf.len() as u64 {
                        jumped = Some(jend);
                        break;
                    }
                    i = (jend - pos) as usize;
                    continue;
                }
            }
            i = j + 1;
        }
        if buf.len() < n {
            break;
        }
        pos = match jumped {
            Some(p) => p,
            None => pos + (buf.len() as u64 - 2),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn jpeg(w: u32, h: u32) -> Vec<u8> {
        let img = image::RgbImage::from_fn(w, h, |x, y| image::Rgb([(x % 255) as u8, (y % 255) as u8, 90]));
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80)
            .encode_image(&img)
            .unwrap();
        out
    }

    /// Fabrique un faux NEF : IFD0 (orientation 6) -> SubIFD avec un JPEG.
    fn fake_nef(big: &[u8], small: &[u8]) -> Vec<u8> {
        let mut f = Vec::new();
        f.extend_from_slice(b"II*\0");
        f.extend_from_slice(&8u32.to_le_bytes());
        // IFD0 à 8 : 3 entrées (orientation, SubIFD, JPEG petit)
        let ifd0 = 8u32;
        let sub = ifd0 + 2 + 4 * 12 + 4;
        let small_off = sub + 2 + 2 * 12 + 4;
        let big_off = small_off + small.len() as u32;
        let entry = |f: &mut Vec<u8>, tag: u16, typ: u16, cnt: u32, val: u32| {
            f.extend_from_slice(&tag.to_le_bytes());
            f.extend_from_slice(&typ.to_le_bytes());
            f.extend_from_slice(&cnt.to_le_bytes());
            f.extend_from_slice(&val.to_le_bytes());
        };
        f.extend_from_slice(&4u16.to_le_bytes());
        entry(&mut f, 0x0112, 3, 1, 6);
        entry(&mut f, 0x014A, 4, 1, sub);
        entry(&mut f, 0x0201, 4, 1, small_off);
        entry(&mut f, 0x0202, 4, 1, small.len() as u32);
        f.extend_from_slice(&0u32.to_le_bytes());
        // SubIFD
        f.extend_from_slice(&2u16.to_le_bytes());
        entry(&mut f, 0x0201, 4, 1, big_off);
        entry(&mut f, 0x0202, 4, 1, big.len() as u32);
        f.extend_from_slice(&0u32.to_le_bytes());
        f.extend_from_slice(small);
        f.extend_from_slice(big);
        f
    }

    #[test]
    fn finds_previews_in_tiff_raw() {
        let big = jpeg(1200, 800);
        let small = jpeg(160, 120);
        let data = fake_nef(&big, &small);
        let dir = std::env::temp_dir().join("planche_test_nef");
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("t.NEF");
        std::fs::File::create(&p).unwrap().write_all(&data).unwrap();
        let (mut s, e) = analyze(&p).unwrap();
        assert_eq!(e.orientation, 6);
        assert_eq!(e.jpegs.len(), 2);
        let j = e.pick(512).unwrap();
        assert_eq!((j.w, j.h), (1200, 800));
        assert_eq!(read_jpeg(&mut s, &j).unwrap(), big);
        assert_eq!(e.pick(100).unwrap().w, 160);
    }

    #[test]
    fn scan_finds_jpeg_in_unknown_container() {
        let big = jpeg(640, 480);
        let mut data = vec![0u8; 5000];
        data.extend_from_slice(&big);
        data.extend_from_slice(&[0u8; 300]);
        let p = std::env::temp_dir().join("planche_test_scan.bin");
        std::fs::write(&p, &data).unwrap();
        let (_, e) = analyze(&p).unwrap();
        assert_eq!(e.jpegs.len(), 1);
        assert_eq!(e.jpegs[0].off, 5000);
        assert_eq!(e.jpegs[0].len, big.len() as u64);
    }
}

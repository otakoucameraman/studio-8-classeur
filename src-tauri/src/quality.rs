//! Analyse gratuite et locale de la qualité des photos, sans internet ni clé :
//! netteté (variance du laplacien), exposition (zones brûlées / bouchées) et
//! rafales / doublons (empreinte dHash + heure de prise de vue).
//! On travaille sur l'aperçu intégré (~1024 px) : jamais de RAW décodé en entier.

use crate::{exifinfo, render, scan};
use image::{DynamicImage, GrayImage};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

type R<T> = Result<T, String>;

/// Taille de travail (grand côté) pour les mesures.
const EDGE: u32 = 1024;
/// En dessous de cette netteté brute, la photo est floue quoi qu'il arrive.
const ABS_BLUR: f32 = 50.0;
/// Netteté de référence minimale (évite qu'une série toute floue paraisse nette).
const MIN_REF: f32 = 150.0;
/// Écart maximal d'empreinte pour deux photos quasi identiques.
const MAX_HAMMING: u32 = 10;
/// Sans heure de prise de vue, on exige une ressemblance plus forte.
const MAX_HAMMING_UNTIMED: u32 = 5;
/// Écart maximal entre deux déclenchements d'une même rafale (secondes).
const MAX_GAP_S: i64 = 3;

/// Mesures brutes d'une photo (mises en cache).
#[derive(Clone, Debug)]
struct Metrics {
    /// Netteté brute : mélange de la meilleure tuile (4×4) et de l'image entière.
    sharp: f32,
    /// Rapport des énergies de gradient horizontal / vertical (≥ 1) : indice de bougé.
    motion: f32,
    /// Luminance moyenne (0-255).
    mean: f32,
    /// Part de pixels brûlés (≥ 250), en %.
    highlights: f32,
    /// Part de pixels bouchés (≤ 5), en %.
    shadows: f32,
    /// Empreinte 64 bits de l'image.
    dhash: u64,
    /// Heure de prise de vue en secondes (EXIF), si connue.
    taken: Option<i64>,
}

/// Résultat renvoyé à l'interface, une fiche par photo.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct QualityResult {
    pub path: String,
    /// Note de netteté 0-100, relative à la série analysée.
    pub sharpness: u8,
    /// Luminance moyenne 0-255.
    pub brightness: u8,
    /// % de hautes lumières brûlées.
    pub highlights: f32,
    /// % d'ombres bouchées.
    pub shadows: f32,
    /// "flou", "bouge", "surexposee", "sousexposee", "doublon", "meilleure_du_groupe".
    pub flags: Vec<String>,
    /// Numéro de rafale / groupe de doublons (même numéro = même groupe).
    pub group_id: Option<u32>,
    /// Taille du groupe (0 si la photo est seule).
    pub group_size: u32,
    /// Pour un doublon : la meilleure photo du groupe.
    pub duplicate_of: Option<String>,
    /// Photo impossible à analyser (vidéo, format illisible…).
    pub error: Option<String>,
}

// ---------- mesures sur l'image ----------

/// Variance du laplacien (4 voisins) sur une zone, avec énergies de gradient x / y.
pub(crate) fn laplacian_var(l: &GrayImage, x0: u32, y0: u32, x1: u32, y1: u32) -> (f32, f64, f64) {
    let (w, h) = l.dimensions();
    let (x0, y0) = (x0.max(1), y0.max(1));
    let (x1, y1) = (x1.min(w - 1), y1.min(h - 1));
    if x1 <= x0 || y1 <= y0 {
        return (0.0, 0.0, 0.0);
    }
    let raw = l.as_raw();
    let at = |x: u32, y: u32| raw[(y * w + x) as usize] as f64;
    let (mut s, mut s2, mut n) = (0f64, 0f64, 0f64);
    let (mut gx, mut gy) = (0f64, 0f64);
    for y in y0..y1 {
        for x in x0..x1 {
            let c = at(x, y);
            let v = at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1) - 4.0 * c;
            s += v;
            s2 += v * v;
            n += 1.0;
            let dx = at(x + 1, y) - c;
            let dy = at(x, y + 1) - c;
            gx += dx * dx;
            gy += dy * dy;
        }
    }
    let m = s / n;
    (((s2 / n) - m * m).max(0.0) as f32, gx, gy)
}

/// Empreinte dHash : image réduite à 9×8, on compare chaque pixel à son voisin.
fn dhash(l: &GrayImage) -> u64 {
    let small = image::imageops::resize(l, 9, 8, image::imageops::FilterType::Triangle);
    let mut h = 0u64;
    for y in 0..8 {
        for x in 0..8 {
            h <<= 1;
            if small.get_pixel(x, y)[0] > small.get_pixel(x + 1, y)[0] {
                h |= 1;
            }
        }
    }
    h
}

/// Toutes les mesures sur une image en niveaux de gris.
fn measure_luma(l: &GrayImage) -> Metrics {
    let (w, h) = l.dimensions();
    // Netteté : le sujet peut être n'importe où → meilleure des 16 tuiles.
    let (global, _, _) = laplacian_var(l, 0, 0, w, h);
    let (mut best, mut bgx, mut bgy) = (0f32, 0f64, 0f64);
    for ty in 0..4 {
        for tx in 0..4 {
            let (v, gx, gy) = laplacian_var(l, tx * w / 4, ty * h / 4, (tx + 1) * w / 4 + 1, (ty + 1) * h / 4 + 1);
            if v > best {
                (best, bgx, bgy) = (v, gx, gy);
            }
        }
    }
    let motion = if bgx.min(bgy) > 0.0 { (bgx.max(bgy) / bgx.min(bgy)) as f32 } else { 1.0 };
    // Exposition.
    let px = l.as_raw();
    let n = px.len().max(1) as f32;
    let (mut sum, mut hi, mut lo) = (0u64, 0u32, 0u32);
    for &p in px {
        sum += p as u64;
        if p >= 250 {
            hi += 1;
        }
        if p <= 5 {
            lo += 1;
        }
    }
    Metrics {
        sharp: 0.8 * best + 0.2 * global,
        motion,
        mean: sum as f32 / n,
        highlights: 100.0 * hi as f32 / n,
        shadows: 100.0 * lo as f32 / n,
        dhash: dhash(l),
        taken: None,
    }
}

/// Image de travail : aperçu intégré pour les RAW, sinon fichier, sinon vignette.
fn load_small(path: &Path) -> R<GrayImage> {
    let img = render::load(path, EDGE).or_else(|e| {
        render::render(render::Kind::Thumb, path)
            .and_then(|(b, _)| image::load_from_memory(&b).map_err(|e| e.to_string()))
            .map_err(|_| e)
    })?;
    let img = if img.width().max(img.height()) > EDGE { img.thumbnail(EDGE, EDGE) } else { img };
    Ok(DynamicImage::to_luma8(&img))
}

/// "AAAA-MM-JJ HH:MM:SS" → secondes (jours civils, sans fuseau : seul l'écart compte).
fn parse_taken(s: &str) -> Option<i64> {
    let n: Vec<i64> = s.split(|c: char| !c.is_ascii_digit()).filter(|p| !p.is_empty()).map(|p| p.parse().ok()).collect::<Option<_>>()?;
    let [y, mo, d, h, mi, se] = n[..] else { return None };
    let (y2, m2) = if mo <= 2 { (y - 1, mo + 9) } else { (y, mo - 3) };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * m2 + 2) / 5 + d - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(days * 86_400 + h * 3600 + mi * 60 + se)
}

fn measure(path: &Path) -> R<Metrics> {
    let mut m = measure_luma(&load_small(path)?);
    m.taken = exifinfo::shot(path).taken.as_deref().and_then(parse_taken);
    Ok(m)
}

// ---------- synthèse de la série ----------

fn find(p: &mut [usize], i: usize) -> usize {
    let mut r = i;
    while p[r] != r {
        r = p[r];
    }
    let mut i = i;
    while p[i] != r {
        let n = p[i];
        p[i] = r;
        i = n;
    }
    r
}

/// Note, drapeaux et groupes de rafales / doublons pour toute la série.
fn finish(items: Vec<(String, R<Metrics>)>) -> Vec<QualityResult> {
    let ok: Vec<(usize, &Metrics)> = items.iter().enumerate().filter_map(|(i, (_, m))| m.as_ref().ok().map(|m| (i, m))).collect();
    // Référence = 90e centile de la série (log : la netteté varie de 1 à 1000).
    let mut sh: Vec<f32> = ok.iter().map(|(_, m)| m.sharp).collect();
    sh.sort_by(|a, b| a.total_cmp(b));
    let p90 = sh.get(((sh.len() as f32 * 0.9) as usize).min(sh.len().saturating_sub(1))).copied().unwrap_or(0.0);
    let reference = p90.max(MIN_REF);

    // Groupes : même image (dHash proche) et déclenchées à quelques secondes d'écart.
    let mut parent: Vec<usize> = (0..items.len()).collect();
    let mut timed: Vec<(i64, usize)> = ok.iter().filter_map(|(i, m)| m.taken.map(|t| (t, *i))).collect();
    timed.sort();
    let metric = |i: usize| items[i].1.as_ref().ok();
    for a in 0..timed.len() {
        for b in a + 1..timed.len() {
            if timed[b].0 - timed[a].0 > MAX_GAP_S {
                break;
            }
            let (i, j) = (timed[a].1, timed[b].1);
            if (metric(i).unwrap().dhash ^ metric(j).unwrap().dhash).count_ones() <= MAX_HAMMING {
                let (ri, rj) = (find(&mut parent, i), find(&mut parent, j));
                parent[ri] = rj;
            }
        }
    }
    let untimed: Vec<usize> = ok.iter().filter(|(_, m)| m.taken.is_none()).map(|(i, _)| *i).collect();
    for a in 0..untimed.len() {
        for b in a + 1..untimed.len() {
            let (i, j) = (untimed[a], untimed[b]);
            if (metric(i).unwrap().dhash ^ metric(j).unwrap().dhash).count_ones() <= MAX_HAMMING_UNTIMED {
                let (ri, rj) = (find(&mut parent, i), find(&mut parent, j));
                parent[ri] = rj;
            }
        }
    }
    let mut groups: HashMap<usize, Vec<usize>> = HashMap::new();
    for (i, _) in &ok {
        let r = find(&mut parent, *i);
        groups.entry(r).or_default().push(*i);
    }
    // Groupes numérotés dans l'ordre des photos ; meilleure = la plus nette.
    let mut info: HashMap<usize, (u32, u32, usize)> = HashMap::new(); // photo → (n°, taille, meilleure)
    let mut multi: Vec<Vec<usize>> = groups.into_values().filter(|g| g.len() > 1).collect();
    multi.iter_mut().for_each(|g| g.sort());
    multi.sort();
    for (n, g) in multi.iter().enumerate() {
        let best = *g
            .iter()
            .max_by(|&&a, &&b| {
                let (ma, mb) = (metric(a).unwrap(), metric(b).unwrap());
                ma.sharp.total_cmp(&mb.sharp).then(mb.highlights.total_cmp(&ma.highlights)).then(b.cmp(&a))
            })
            .unwrap();
        for &i in g {
            info.insert(i, (n as u32 + 1, g.len() as u32, best));
        }
    }

    items
        .iter()
        .enumerate()
        .map(|(i, (path, m))| {
            let m = match m {
                Ok(m) => m,
                Err(e) => return QualityResult { path: path.clone(), error: Some(e.clone()), ..Default::default() },
            };
            let score = (100.0 * (1.0 + m.sharp).ln() / (1.0 + reference).ln()).clamp(0.0, 100.0);
            let mut flags = Vec::new();
            let blurry = m.sharp < ABS_BLUR || (ok.len() >= 5 && m.sharp < 0.15 * reference);
            if blurry {
                flags.push("flou".to_string());
                if m.motion > 4.0 {
                    flags.push("bouge".to_string());
                }
            }
            if m.highlights > 8.0 || m.mean > 210.0 {
                flags.push("surexposee".to_string());
            }
            if m.mean < 45.0 && m.shadows > 20.0 {
                flags.push("sousexposee".to_string());
            }
            let (group_id, group_size, duplicate_of) = match info.get(&i) {
                Some(&(n, size, best)) if best == i => {
                    flags.push("meilleure_du_groupe".to_string());
                    (Some(n), size, None)
                }
                Some(&(n, size, best)) => {
                    flags.push("doublon".to_string());
                    (Some(n), size, Some(items[best].0.clone()))
                }
                None => (None, 0, None),
            };
            QualityResult {
                path: path.clone(),
                sharpness: score.round() as u8,
                brightness: m.mean.round() as u8,
                highlights: (m.highlights * 10.0).round() / 10.0,
                shadows: (m.shadows * 10.0).round() / 10.0,
                flags,
                group_id,
                group_size,
                duplicate_of,
                error: None,
            }
        })
        .collect()
}

// ---------- lot complet : cache, threads, annulation ----------

fn cache() -> &'static Mutex<HashMap<String, Metrics>> {
    static C: OnceLock<Mutex<HashMap<String, Metrics>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

fn cancelled() -> &'static Mutex<HashSet<String>> {
    static C: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

fn is_cancelled(job: &str) -> bool {
    cancelled().lock().unwrap_or_else(|e| e.into_inner()).contains(job)
}

/// Analyse toutes les photos (sur plusieurs cœurs), puis synthèse de la série.
fn analyze(paths: Vec<String>, stop: &(dyn Fn() -> bool + Sync), progress: &(dyn Fn(usize, usize) + Sync)) -> R<Vec<QualityResult>> {
    let total = paths.len();
    let mut slots: Vec<Option<R<Metrics>>> = vec![None; total];
    let mut todo: Vec<(usize, String)> = Vec::new();
    {
        let c = cache().lock().unwrap_or_else(|e| e.into_inner());
        for (i, p) in paths.iter().enumerate() {
            let path = Path::new(p);
            let ext = path.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            match scan::kind_of(&ext) {
                Some("raw") | Some("image") | Some("psd") => {}
                Some("video") => {
                    slots[i] = Some(Err("Vidéo : non analysée".into()));
                    continue;
                }
                _ => {
                    slots[i] = Some(Err("Format non analysé".into()));
                    continue;
                }
            }
            let Ok(md) = std::fs::metadata(path) else {
                slots[i] = Some(Err("Fichier introuvable".into()));
                continue;
            };
            let key = format!("{p}|{}|{}", md.len(), scan::ms(md.modified()));
            match c.get(&key) {
                Some(m) => slots[i] = Some(Ok(m.clone())),
                None => todo.push((i, key)),
            }
        }
    }
    let done = AtomicUsize::new(total - todo.len());
    progress(done.load(Ordering::Relaxed), total);
    let next = AtomicUsize::new(0);
    let found = Mutex::new(Vec::new());
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 8);
    let step = (total / 100).max(1);
    std::thread::scope(|sc| {
        for _ in 0..threads.min(todo.len()) {
            sc.spawn(|| loop {
                if stop() {
                    break;
                }
                let k = next.fetch_add(1, Ordering::Relaxed);
                let Some((i, key)) = todo.get(k) else { break };
                // Un fichier qui fait paniquer le décodeur donne une erreur, sans tuer le lot.
                let r = std::panic::catch_unwind(|| measure(Path::new(&paths[*i]))).unwrap_or_else(|_| Err("Fichier illisible".into()));
                found.lock().unwrap_or_else(|e| e.into_inner()).push((*i, key.clone(), r));
                let d = done.fetch_add(1, Ordering::Relaxed) + 1;
                if d.is_multiple_of(step) || d == total {
                    progress(d, total);
                }
            });
        }
    });
    if stop() {
        return Err("Analyse annulée.".into());
    }
    {
        let mut c = cache().lock().unwrap_or_else(|e| e.into_inner());
        if c.len() > 100_000 {
            c.clear();
        }
        for (i, key, r) in found.into_inner().unwrap_or_else(|e| e.into_inner()) {
            if let Ok(m) = &r {
                c.insert(key, m.clone());
            }
            slots[i] = Some(r);
        }
    }
    let items = paths.into_iter().zip(slots).map(|(p, r)| (p, r.unwrap_or_else(|| Err("Non analysée".into())))).collect();
    Ok(finish(items))
}

#[derive(Serialize, Clone)]
struct Progress<'a> {
    job: &'a str,
    done: usize,
    total: usize,
}

/// Analyse locale gratuite d'une série ; émet "quality-progress" {job, done, total}.
#[tauri::command]
pub async fn quality_analyze(app: AppHandle, paths: Vec<String>, job: String) -> R<Vec<QualityResult>> {
    tauri::async_runtime::spawn_blocking(move || {
        let stop = || is_cancelled(&job);
        let progress = |done, total| {
            let _ = app.emit("quality-progress", Progress { job: &job, done, total });
        };
        let r = analyze(paths, &stop, &progress);
        cancelled().lock().unwrap_or_else(|e| e.into_inner()).remove(&job);
        r
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Arrête l'analyse en cours portant ce numéro de tâche.
#[tauri::command]
pub fn quality_cancel(job: String) {
    cancelled().lock().unwrap_or_else(|e| e.into_inner()).insert(job);
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{GrayImage, Luma};

    fn checker(w: u32, h: u32, cell: u32, shift: u32) -> GrayImage {
        GrayImage::from_fn(w, h, |x, y| Luma([if ((x + shift) / cell + y / cell) % 2 == 0 { 30 } else { 220 }]))
    }

    fn ok(m: Metrics) -> R<Metrics> {
        Ok(m)
    }

    #[test]
    fn nette_contre_floue() {
        let sharp = checker(800, 600, 8, 0);
        let blurred = image::imageops::blur(&sharp, 6.0);
        let (a, b) = (measure_luma(&sharp), measure_luma(&blurred));
        assert!(a.sharp > 10.0 * b.sharp, "{} vs {}", a.sharp, b.sharp);
        assert!(b.sharp < ABS_BLUR);
        let r = finish(vec![("a".into(), ok(a)), ("b".into(), ok(b))]);
        assert!(!r[0].flags.contains(&"flou".to_string()));
        assert!(r[1].flags.contains(&"flou".to_string()));
        assert!(r[0].sharpness > r[1].sharpness);
        assert_eq!(r[0].sharpness, 100);
    }

    #[test]
    fn sujet_net_dans_un_coin() {
        // Fond flou, petit sujet net en haut à gauche : la meilleure tuile le trouve.
        let mut img = image::imageops::blur(&checker(800, 600, 8, 0), 6.0);
        let sharp = checker(200, 150, 8, 0);
        image::imageops::replace(&mut img, &sharp, 0, 0);
        let m = measure_luma(&img);
        assert!(m.sharp > ABS_BLUR * 4.0, "{}", m.sharp);
    }

    #[test]
    fn exposition() {
        let dark = GrayImage::from_fn(400, 300, |x, _| Luma([(x % 3) as u8]));
        let bright = GrayImage::from_fn(400, 300, |x, _| Luma([252 + (x % 3) as u8]));
        let mid = checker(400, 300, 8, 0);
        let r = finish(vec![
            ("d".into(), ok(measure_luma(&dark))),
            ("b".into(), ok(measure_luma(&bright))),
            ("m".into(), ok(measure_luma(&mid))),
        ]);
        assert!(r[0].flags.contains(&"sousexposee".to_string()));
        assert!(!r[0].flags.contains(&"surexposee".to_string()));
        assert!(r[1].flags.contains(&"surexposee".to_string()));
        assert!(!r[2].flags.iter().any(|f| f.contains("expose")));
    }

    #[test]
    fn rafale_et_doublons() {
        // Deux images quasi identiques (une légèrement floue) à 1 s d'écart,
        // une troisième différente au même moment, une quatrième identique mais 1 h plus tard.
        let base = GrayImage::from_fn(640, 480, |x, y| Luma([((x * 255 / 640) as u8).wrapping_add(((y / 40) * 17) as u8)]));
        let mut nette = base.clone();
        image::imageops::replace(&mut nette, &checker(160, 120, 4, 0), 240, 180);
        let floue = image::imageops::blur(&nette, 1.5);
        let autre = image::imageops::rotate180(&nette);
        let t = parse_taken("2026-05-06 07:08:09").unwrap();
        let with = |img: &GrayImage, dt: i64| {
            let mut m = measure_luma(img);
            m.taken = Some(t + dt);
            ok(m)
        };
        let r = finish(vec![
            ("floue".into(), with(&floue, 0)),
            ("nette".into(), with(&nette, 1)),
            ("autre".into(), with(&autre, 1)),
            ("tard".into(), with(&nette, 3600)),
        ]);
        assert_eq!(r[0].group_id, Some(1));
        assert_eq!(r[1].group_id, Some(1));
        assert_eq!(r[0].group_size, 2);
        assert!(r[0].flags.contains(&"doublon".to_string()));
        assert_eq!(r[0].duplicate_of.as_deref(), Some("nette"));
        assert!(r[1].flags.contains(&"meilleure_du_groupe".to_string()));
        assert_eq!(r[2].group_id, None);
        assert_eq!(r[3].group_id, None);
    }

    #[test]
    fn heure_de_prise_de_vue() {
        let a = parse_taken("2026-03-01 00:00:00").unwrap();
        let b = parse_taken("2026-02-28 23:59:58").unwrap();
        assert_eq!(a - b, 2);
        assert_eq!(parse_taken("2024-12-31 23:59:59").unwrap() + 1, parse_taken("2025-01-01 00:00:00").unwrap());
        assert!(parse_taken("n'importe quoi").is_none());
    }

    #[test]
    fn fichiers_reels_et_annulation() {
        let dir = std::env::temp_dir().join(format!("planche-quality-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("nette.png");
        let b = dir.join("floue.png");
        checker(1600, 1200, 16, 0).save(&a).unwrap();
        image::imageops::blur(&checker(1600, 1200, 16, 0), 12.0).save(&b).unwrap();
        let v = dir.join("clip.mp4");
        std::fs::write(&v, b"x").unwrap();
        let paths: Vec<String> = [&a, &b, &v].iter().map(|p| p.to_string_lossy().into_owned()).collect();
        let seen = AtomicUsize::new(0);
        let r = analyze(paths.clone(), &|| false, &|d, _| {
            seen.fetch_max(d, Ordering::Relaxed);
        })
        .unwrap();
        assert_eq!(seen.load(Ordering::Relaxed), 3);
        assert!(r[0].error.is_none() && r[1].error.is_none());
        assert!(r[1].flags.contains(&"flou".to_string()), "{:?}", r[1]);
        assert!(!r[0].flags.contains(&"flou".to_string()), "{:?}", r[0]);
        assert!(r[2].error.is_some());
        // Deuxième passage : servi par le cache, même résultat.
        let r2 = analyze(paths.clone(), &|| false, &|_, _| {}).unwrap();
        assert_eq!(r2[0].sharpness, r[0].sharpness);
        // Annulation.
        assert!(analyze(paths, &|| true, &|_, _| {}).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

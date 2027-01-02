//! « Ce dossier est-il une séance ? » Règle unique pour tous les chemins qui créent ou
//! reconnaissent des projets (recherche automatique, « Suivre », « Faire choisir le client »).
//!
//! Sur un disque, on trouve trois sortes de dossiers :
//! - les dossiers de RANGEMENT, qui regroupent plusieurs séances : catégories (CLIENT,
//!   WEDDING, PROJET PERSO…), années, mois (même mal écrits : JUIELLET, FEFRIER, aout…),
//!   « 12 - Décembre », « Semaine 3 - … », jours (« 12 décembre »), dossiers de dates qui
//!   contiennent plusieurs séances ;
//! - les dossiers de TRAVAIL d'une séance : CaptureOne, Ori_Evoto, ARETOUCHER, Sélection,
//!   jpg, RAW, ext, 100XXXXX, CIVIL / DOT d'un mariage, 01_RAW… de l'appli ;
//! - la SÉANCE elle-même : le premier dossier sous le dernier dossier de rangement
//!   (CLIENT/aout/dalia, PROJET PERSO/2026/NOVEMBRE/Ivorianne, WEDDING/DECEMBRE/LAPKA).
//!   Rangement de l'appli : PHOTOS/CLIENTS/2026/Décembre/« Awa - 12 décembre » (nom - date),
//!   séance même vide ou avec seulement 02_SELECTION. Mariages et événements :
//!   PHOTOS/MARIAGES/2026/« Stella », une seule séance avec DOT, CIVIL… dedans. Rangement par nom :
//!   CLIENTS/Awa/PHOTOS/« Shooting 1 », CLIENTS/Awa/VIDEOS/« Tournage 1 » ;
//! - à part, les RETOUCHES et vidéos finales (PHOTOS RETOUCHEES, VIDEOS EXPORTEES) : jamais des
//!   séances à suivre, même si leurs dossiers portent les mêmes noms.

use crate::scan;
use std::fs;
use std::path::{Path, PathBuf};

/// Ce que dit le nom seul d'un dossier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// CLIENT, WEDDING, PROJET PERSO, ÉVÉNEMENTS…
    Category(&'static str),
    /// PHOTOS, VIDEOS, LIVRAISON CLIENTS, PHOTO RETOUCHE…
    Generic,
    /// 2025, 2026.
    Year,
    /// aout, JUIELLET, « 12 - Décembre », « Décembre 2026 ».
    Month,
    /// « Semaine 3 - 15 au 21 déc ».
    Week,
    /// « 12 décembre », « 5 déc » : le dossier du jour (PHOTOS/CLIENTS/2026/Décembre/12 décembre).
    Day,
    /// 16:07:2026, 2026-07-16.
    Date,
    /// Un mois avec d'autres mots (« anv juillet »).
    Mixed,
    /// Sous-dossier de travail d'une séance.
    Work,
    /// Un nom (client, modèle, mariés…).
    Name,
}

/// Rôle d'un dossier, d'après son nom, sa place et ce qu'il contient.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Category(&'static str),
    Container,
    Work,
    Shoot,
}

/// Minuscules, sans accents (« PROJÀET » -> « projaet »).
pub fn fold(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars().flat_map(char::to_lowercase) {
        match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => out.push('a'),
            'ç' => out.push('c'),
            'è' | 'é' | 'ê' | 'ë' => out.push('e'),
            'ì' | 'í' | 'î' | 'ï' => out.push('i'),
            'ñ' => out.push('n'),
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' => out.push('o'),
            'ù' | 'ú' | 'û' | 'ü' => out.push('u'),
            'ý' | 'ÿ' => out.push('y'),
            'œ' => out.push_str("oe"),
            'æ' => out.push_str("ae"),
            // Diacritiques combinants (noms en NFD sur macOS).
            '\u{300}'..='\u{36f}' => {}
            c => out.push(c),
        }
    }
    out
}

fn words(name: &str) -> Vec<String> {
    fold(name).split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

pub fn lev(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut cur = vec![i; b.len() + 1];
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
        }
        prev = cur;
    }
    prev[b.len()]
}

/// Même mot à une ou deux fautes près (mots d'au moins 5 lettres, même première lettre).
fn near(w: &str, target: &str) -> bool {
    if w == target {
        return true;
    }
    // Prénoms proches d'un mot de rangement (« Marianne » / « mariage ») : ce sont des clients.
    const FIRST_NAMES: &[&str] = &[
        "marianne", "mariane", "marianna", "mariana", "mariama", "mariame", "mariam", "marlene", "marine", "auguste", "augusta", "augustin", "augustine",
        "evens", "evan", "evans", "evann", "clint", "clinton", "clement", "clemence", "juliet", "juliette", "julien", "julienne", "juliana", "juliane",
        "avrile", "avrilia", "perla", "persis", "octavie", "octave", "octavia", "retha",
    ];
    if FIRST_NAMES.contains(&w) {
        return false;
    }
    let n = w.chars().count().min(target.chars().count());
    if n < 5 || w.chars().next() != target.chars().next() {
        return false;
    }
    lev(w, target) <= if n >= 7 { 2 } else { 1 }
}

const MONTHS_LONG: &[&str] = &[
    "janvier", "fevrier", "avril", "juillet", "septembre", "octobre", "novembre", "decembre", "january", "february",
    "april", "august", "september", "october", "november", "december",
];
const MONTHS_EXACT: &[&str] = &[
    "aout", "mars", "mai", "juin", "march", "may", "june", "july", "janv", "fevr", "juil", "sept", "oct", "nov", "dec",
];

pub fn is_month(w: &str) -> bool {
    MONTHS_EXACT.contains(&w) || MONTHS_LONG.iter().any(|m| near(w, m))
}

fn is_year(w: &str) -> bool {
    w.len() == 4 && (w.starts_with("19") || w.starts_with("20")) && w.chars().all(|c| c.is_ascii_digit())
}

/// Mot de catégorie -> type de projet.
fn category_word(w: &str) -> Option<&'static str> {
    // Écrit exactement : « Modeste » est un prénom.
    if ["modele", "modeles"].contains(&w) {
        return Some("perso");
    }
    const C: &[(&str, &str)] = &[
        ("client", "client"), ("clients", "client"), ("wedding", "mariage"), ("weddings", "mariage"),
        ("mariage", "mariage"), ("mariages", "mariage"), ("perso", "perso"), ("personnel", "perso"),
        ("personnels", "perso"), ("evenement", "evenement"), ("evenements", "evenement"), ("event", "evenement"),
        ("events", "evenement"), ("anniversaire", "evenement"), ("anniversaires", "evenement"), ("anniv", "evenement"),
    ];
    C.iter().find(|(k, _)| near(w, k)).map(|(_, c)| *c)
}

/// Mots des dossiers de rangement sans type (« PHOTOS », « LIVRAISON CLIENTS »…).
fn generic_word(w: &str) -> bool {
    const G: &[&str] = &[
        "photo", "photos", "video", "videos", "images", "livraison", "livraisons", "retouche", "retouches", "retouchees", "exportees", "archive",
        "archives", "backup", "sauvegarde", "sauvegardes", "divers", "shootings", "projet", "projets", "seances",
    ];
    G.iter().any(|g| near(w, g))
}

/// « SELECTION CLIENT AWA » : dossier Sélection créé par l'appli au nom du client. Un dossier de
/// travail, jamais une cliente de plus.
pub fn is_named_selection(name: &str) -> bool {
    let ws = words(name);
    ws.len() > 2 && ws[0] == "selection" && ws[1] == "client"
}

/// Sous-dossier de travail d'une séance (le nom compacté : « Ori_Evoto3 » -> « orievoto3 »).
fn work_name(name: &str) -> bool {
    if is_named_selection(name) {
        return true;
    }
    let ws = words(name);
    // « 01_RAW », « 02 - SELECTION » : numéro de rangement devant.
    let core: String = ws.iter().skip_while(|w| w.chars().all(|c| c.is_ascii_digit()) && ws.len() > 1).cloned().collect();
    if core.is_empty() {
        return false;
    }
    const EXACT: &[&str] = &[
        "captureone", "capture", "selects", "output", "trash", "cache", "proxies", "thumbnails", "raw", "raws", "raf",
        "brut", "bruts", "jpg", "jpeg", "jpegs", "jpgs", "tif", "tiff", "png", "ext", "export", "exports", "exportes",
        "dcim", "civil", "dot", "rushes", "selection", "selections", "select", "retouche", "retouches", "retouchees",
        "retouchee", "aretoucher", "livraison", "originaux", "originals", "original", "sources", "rejets", "hd", "web",
        "edit", "edits", "final", "finals", "finales", "audio", "lowres", "highres", "asset", "assets", "montage", "montages",
    ];
    if EXACT.contains(&core.as_str()) {
        return true;
    }
    let digits_after = |p: &str| core.strip_prefix(p).is_some_and(|r| r.chars().all(|c| c.is_ascii_digit()));
    // Caméra : 100NIKON, 101SIXTN, 100CANON.
    let b = core.as_bytes();
    let camera = core.len() == 8 && b[..3].iter().all(u8::is_ascii_digit) && b[3..].iter().any(u8::is_ascii_alphabetic);
    camera
        || ["settings", "orievoto", "aretoucher", "selection", "selections", "export", "jpg", "raw"].iter().any(|p| digits_after(p))
        || core.starts_with("photosselection")
        || core.starts_with("selectionphoto")
}

/// « 12 décembre », « 05 Décembre », « 5 déc » : un jour (1 ou 2 chiffres, 1 à 31), des
/// espaces, un mois, rien d'autre. « 12 - Décembre » (avec tiret) reste un mois.
fn is_day(t: &str) -> bool {
    let mut it = t.split(' ').filter(|w| !w.is_empty());
    let (Some(d), Some(m), None) = (it.next(), it.next(), it.next()) else { return false };
    let m = fold(m);
    (1..=2).contains(&d.len())
        && d.chars().all(|c| c.is_ascii_digit())
        && d.parse::<u32>().is_ok_and(|n| (1..=31).contains(&n))
        && m.chars().all(|c| c.is_ascii_alphabetic())
        && is_month(&m)
}

/// Numéro du mois d'un mot (déjà en minuscules sans accents) : « decembre », « dec », « aout »…
fn month_num(w: &str) -> Option<u32> {
    const M: &[(&str, u32)] = &[
        ("janvier", 1), ("january", 1), ("janv", 1), ("jan", 1), ("fevrier", 2), ("february", 2), ("fevr", 2),
        ("fev", 2), ("feb", 2), ("mars", 3), ("march", 3), ("mar", 3), ("avril", 4), ("april", 4), ("avr", 4),
        ("apr", 4), ("mai", 5), ("may", 5), ("juin", 6), ("june", 6), ("juillet", 7), ("july", 7), ("juil", 7),
        ("aout", 8), ("august", 8), ("aug", 8), ("septembre", 9), ("september", 9), ("sept", 9), ("sep", 9),
        ("octobre", 10), ("october", 10), ("oct", 10), ("novembre", 11), ("november", 11), ("nov", 11),
        ("decembre", 12), ("december", 12), ("dec", 12),
    ];
    M.iter().find(|(k, _)| *k == w).or_else(|| M.iter().find(|(k, _)| k.len() >= 5 && near(w, k))).map(|(_, m)| *m)
}

/// Numéro du mois d'un dossier de mois : « JUIELLET » -> 7, « 12 - Décembre » -> 12.
pub fn month_of(name: &str) -> Option<u32> {
    words(name).iter().find_map(|w| month_num(w))
}

/// Nom d'un dossier du jour, écrit de n'importe quelle façon : « 12 décembre », « 5 déc »,
/// « 12-décembre », « 12 déc. », « 1er décembre », « 12 décembre 2026 », « 12 - Décembre ».
/// Rend (jour, mois). Sans contexte, « 12 - Décembre » est un MOIS (ancienne arborescence) :
/// cette forme large ne sert que sous un mois déjà traversé (voir `kind_in`).
pub fn day_of(name: &str) -> Option<(u32, u32)> {
    let ws = words(name.trim());
    let (d, m) = match ws.as_slice() {
        [d, m] => (d, m),
        [d, m, y] if is_year(y) => (d, m),
        _ => return None,
    };
    let d = match d.as_str() {
        "1er" | "1re" | "1ere" | "01er" => 1,
        x if (1..=2).contains(&x.len()) && x.chars().all(|c| c.is_ascii_digit()) => x.parse().ok()?,
        _ => return None,
    };
    let m = month_num(m)?;
    (1..=31).contains(&d).then_some((d, m))
}

/// « Awa - 12 décembre », « Mariage Kouamé & Ama - 16 mai » : un nom suivi de la date du
/// shooting (dossier de projet de l'appli). Rend (nom, jour, mois). « 12 - Décembre » (mois),
/// « Semaine 3 - 15 au 21 déc » ou « 2026 - 12 décembre » n'en sont pas.
pub fn project_date(name: &str) -> Option<(String, u32, u32)> {
    let t = name.trim();
    let t = without_copy_number(t);
    let (base, date) = [" - ", " – ", " — "].iter().filter_map(|sep| t.rsplit_once(sep)).max_by_key(|(b, _)| b.len())?;
    let base = base.trim();
    let date = date.trim();
    // La date seule : jour (1 ou 2 chiffres, ou « 1er ») puis mois, rien d'autre.
    let ws = words(date);
    if ws.len() != 2 || date.contains('-') {
        return None;
    }
    let (d, m) = day_of(date)?;
    if !project_base(base) {
        return None;
    }
    Some((base.to_string(), d, m))
}

/// Deuxième dossier du même nom : « Awa - 12 décembre (2) » -> « Awa - 12 décembre ».
pub fn without_copy_number(t: &str) -> &str {
    match t.rsplit_once(" (") {
        Some((b, n)) if n.strip_suffix(')').is_some_and(|n| !n.is_empty() && n.len() <= 3 && n.chars().all(|c| c.is_ascii_digit())) => b.trim_end(),
        _ => t,
    }
}

/// Le nom devant la date peut-il être celui d'un projet ? Pas une année, une semaine, un jour, une
/// date, ni un mois écrit avec un nombre ou plusieurs mots (« Décembre 2026 »,
/// « 12 - Décembre »). Un mot seul qui est aussi un mois est un prénom : « Avril - 12 décembre ».
fn project_base(base: &str) -> bool {
    let base = base.trim();
    if base.is_empty() {
        return false;
    }
    // « 02_SELECTION » : dossier de travail de l'appli, jamais un projet. « SELECTION » tapé par le
    // photographe, si.
    let b = base.as_bytes();
    if b.len() > 3 && b[..2].iter().all(u8::is_ascii_digit) && b[2] == b'_' {
        return false;
    }
    match classify(base) {
        Kind::Year | Kind::Week | Kind::Day | Kind::Date => false,
        Kind::Month => {
            let ws = words(base);
            ws.len() == 1 && ws[0].chars().all(|c| c.is_ascii_alphabetic())
        }
        _ => true,
    }
}

/// Date écrite à la fin d'un nom saisi, sous toutes ses formes : « Awa - 12 décembre », « Awa - 5 déc »,
/// « Mariage Kouamé - 12 décembre 2026 », « Awa 12 décembre », « Awa le 12 décembre »,
/// « Séance du 2023-02-02 ». Rend (nom devant, jour, mois, année si écrite, avec tiret ou date ISO).
/// Sans tiret (« Awa 12 décembre »), la forme est ambiguë (« Studio 8 mai ») : `exact` est faux et
/// l'appelant ne la retient que si elle tombe sur le jour même du shooting.
pub struct TrailingDate {
    pub base: String,
    pub day: u32,
    pub month: u32,
    pub year: Option<i32>,
    pub exact: bool,
}

pub fn trailing_date(name: &str) -> Option<TrailingDate> {
    let t = name.trim();
    // Mots de liaison laissés devant la date : « Awa le », « Séance du ».
    let clean = |b: &str| -> String {
        let mut b = b.trim().trim_end_matches(['-', '–', '—', ',', ' ']).trim().to_string();
        for w in [" le", " du", " au", " Le", " Du", " LE", " DU"] {
            if let Some(x) = b.strip_suffix(w) {
                b = x.trim_end_matches(['-', '–', '—', ',', ' ']).trim().to_string();
                break;
            }
        }
        b
    };
    // 1. « <nom> - <jour> <mois> [<année>] ».
    if let Some((base, date)) = [" - ", " – ", " — "].iter().filter_map(|sep| t.rsplit_once(sep)).max_by_key(|(b, _)| b.len()) {
        let date = date.trim();
        if !date.contains('-') {
            if let Some((d, m)) = day_of(date) {
                let ws = words(date);
                let year = (ws.len() == 3).then(|| ws[2].parse().ok()).flatten();
                let base = clean(base);
                if project_base(&base) {
                    return Some(TrailingDate { base, day: d, month: m, year, exact: true });
                }
            }
        }
    }
    let toks: Vec<&str> = t.split_whitespace().collect();
    // 2. Date ISO ou numérique au bout : « Séance du 2023-02-02 », « Awa 12/12/2026 ».
    if let Some(last) = toks.last() {
        let nums: Vec<&str> = last.split(['-', '/', '.', ':']).collect();
        if nums.len() == 3 && nums.iter().all(|x| !x.is_empty() && x.chars().all(|c| c.is_ascii_digit())) {
            let v: Vec<i64> = nums.iter().filter_map(|x| x.parse().ok()).collect();
            let (y, m, d) = if nums[0].len() == 4 { (v[0], v[1], v[2]) } else if nums[2].len() == 4 { (v[2], v[1], v[0]) } else { (0, 0, 0) };
            if (1..=12).contains(&m) && (1..=31).contains(&d) && y >= 1900 {
                let base = clean(&toks[..toks.len() - 1].join(" "));
                if project_base(&base) {
                    return Some(TrailingDate { base, day: d as u32, month: m as u32, year: Some(y as i32), exact: true });
                }
            }
        }
    }
    // 3. Sans tiret : « Awa 12 décembre [2026] ».
    for n in [3usize, 2] {
        if toks.len() <= n {
            continue;
        }
        let tail = toks[toks.len() - n..].join(" ");
        if let Some((d, m)) = day_of(&tail) {
            let ws = words(&tail);
            if ws.len() != n {
                continue;
            }
            let year = (n == 3).then(|| ws[2].parse().ok()).flatten();
            let base = clean(&toks[..toks.len() - n].join(" "));
            if project_base(&base) {
                return Some(TrailingDate { base, day: d, month: m, year, exact: false });
            }
        }
    }
    None
}

/// Ce que dit le nom, sachant si un mois a déjà été traversé au-dessus : sous un mois,
/// « 12-décembre », « 1er décembre » ou « 12 décembre 2026 » sont des jours.
pub fn kind_in(name: &str, month_seen: bool) -> Kind {
    match classify(name) {
        Kind::Month | Kind::Mixed if month_seen && day_of(name).is_some() => Kind::Day,
        k => k,
    }
}

/// Ce que dit le nom seul.
pub fn classify(name: &str) -> Kind {
    let t = name.trim();
    let ws = words(t);
    if ws.is_empty() {
        return Kind::Name;
    }
    // « Semaine 3 - 15 au 21 déc », « Week 2 », pas « Semaine de la mode » ni « Week-end Assinie ».
    if (ws[0] == "semaine" || ws[0] == "week") && ws.get(1).is_none_or(|w| w.starts_with(|c: char| c.is_ascii_digit()) || ["du", "au"].contains(&w.as_str())) {
        return Kind::Week;
    }
    if is_day(t) {
        return Kind::Day;
    }
    // Date : trois nombres dont une année (16:07:2026, 2026-07-16, 16-07-2026).
    if ws.len() == 3 && ws.iter().all(|w| w.chars().all(|c| c.is_ascii_digit())) && ws.iter().any(|w| is_year(w)) {
        return Kind::Date;
    }
    if ws.iter().all(|w| is_year(w)) {
        return Kind::Year;
    }
    if work_name(t) {
        return Kind::Work;
    }
    let num = |w: &String| w.chars().all(|c| c.is_ascii_digit());
    let month = ws.iter().any(|w| is_month(w));
    // Catégories et rangements : tous les mots en font partie (chiffres et années permis).
    let all_known = ws.iter().all(|w| num(w) || category_word(w).is_some() || generic_word(w));
    if all_known && ws.iter().any(|w| !num(w)) {
        // « LIVRAISON CLIENTS », « PHOTO RETOUCHE » : pas une catégorie de séances.
        let not_shoots = ws.iter().any(|w| ["livraison", "livraisons", "retouche", "retouches", "retouchees", "exportees"].iter().any(|g| near(w, g)));
        if !not_shoots {
            if let Some(c) = ws.iter().find_map(|w| category_word(w)) {
                return Kind::Category(c);
            }
        }
        return Kind::Generic;
    }
    if month && ws.iter().all(|w| num(w) || is_month(w)) {
        return Kind::Month;
    }
    // « anv juillet » : un mois avec d'autres mots. Une année seule avec un nom
    // (« Mariage Kouamé 2026 ») reste un nom de séance.
    if month {
        return Kind::Mixed;
    }
    Kind::Name
}

fn ext_media(name: &str) -> bool {
    Path::new(name).extension().map(|x| x.to_string_lossy().to_lowercase()).is_some_and(|x| scan::kind_of(&x).is_some())
}

pub fn subdirs(d: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(d)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false) && !scan::is_hidden(&e.file_name().to_string_lossy()) && !crate::sauvegarde::is_home(&e.file_name().to_string_lossy()))
        .map(|e| e.path())
        .collect();
    v.sort();
    v
}

fn name_of(d: &Path) -> String {
    d.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Photos ou vidéos directement dans le dossier.
pub fn direct_media(d: &Path) -> usize {
    fs::read_dir(d)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            // « ._DSC_1.NEF » (AppleDouble de macOS sur exFAT) n'est pas une photo.
            let n = e.file_name().to_string_lossy().into_owned();
            e.file_type().map(|t| t.is_file()).unwrap_or(false) && !scan::is_hidden(&n) && ext_media(&n)
        })
        .count()
}

/// Une photo ou vidéo quelque part dessous (sous-dossiers compris).
pub fn has_media(d: &Path, depth: u32) -> bool {
    let Ok(rd) = fs::read_dir(d) else { return false };
    let mut dirs = Vec::new();
    for e in rd.flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if scan::is_hidden(&n) {
            continue;
        }
        match e.file_type() {
            Ok(t) if t.is_dir() => dirs.push(e.path()),
            Ok(_) if ext_media(&n) => return true,
            _ => {}
        }
    }
    depth > 0 && dirs.iter().any(|x| has_media(x, depth - 1))
}

/// Sous-dossiers « nommés » (pas de travail) qui contiennent des photos ou vidéos.
fn named_subs(d: &Path) -> usize {
    subdirs(d).iter().filter(|s| classify(&name_of(s)) != Kind::Work && has_media(s, 4)).count()
}

fn is_time(k: &Kind) -> bool {
    matches!(k, Kind::Year | Kind::Month | Kind::Week | Kind::Day | Kind::Date)
}

/// Une année, un mois, une semaine ou une date est rangé au-dessus, sous une catégorie
/// (PHOTOS/MARIAGES/2026/12 - Décembre/Semaine 3/…).
fn dated_above(dir: &Path) -> bool {
    let mut time = false;
    for a in dir.ancestors().skip(1).take(6) {
        match classify(&name_of(a)) {
            Kind::Category(_) => return time,
            k if is_time(&k) => time = true,
            _ => {}
        }
    }
    false
}

/// Une séance rangée par nom : « Shooting 1 » dans PHOTOS, « Tournage 2 » dans VIDEOS.
pub fn numbered(dir: &Path) -> bool {
    crate::drives::shoot_number(&name_of(dir)).is_some() && dir.parent().is_some_and(|p| side_name(&name_of(p)))
}

/// « PHOTOS », « VIDEOS », « Mes photos » : un côté du dossier d'une personne.
fn side_name(n: &str) -> bool {
    classify(n) == Kind::Generic && words(n).iter().any(|w| ["photo", "photos", "video", "videos"].contains(&w.as_str()))
}

/// Le dossier d'une personne (« Awa »), ou un de ses côtés (« Awa/PHOTOS »), avec des séances numérotées.
fn holds_numbered(dir: &Path) -> bool {
    let has = |d: &Path| side_name(&name_of(d)) && subdirs(d).iter().any(|s| numbered(s));
    has(dir) || (!matches!(classify(&name_of(dir)), Kind::Category(_)) && subdirs(dir).iter().any(|d| has(d)))
}

/// Le nom à montrer et à donner à une séance : celui de la personne pour « Awa/PHOTOS/Shooting 1 », sinon
/// celui du dossier.
pub fn title(dir: &Path) -> String {
    match dir.parent().and_then(Path::parent) {
        Some(who) if numbered(dir) => label(who),
        _ => label(dir),
    }
}

/// Rôle d'un dossier rangé dans un dossier de rangement. `month_seen` : un mois a déjà été
/// traversé au-dessus (un « Mars » rangé dans AVRIL est alors un modèle, pas un mois).
/// `dated` : une année, un mois, une semaine ou une date a été traversé. Une catégorie
/// n'est jamais rangée sous une date : « Mariage », « Shooting perso », « Client 2 » y sont
/// des séances (noms proposés par l'appli quand le client est vide).
pub fn role_in(dir: &Path, month_seen: bool, dated: bool) -> Role {
    // CLIENTS/Awa/PHOTOS/Shooting 1 : la séance ; « Awa » et « PHOTOS » la rangent.
    if numbered(dir) {
        return Role::Shoot;
    }
    if holds_numbered(dir) {
        return Role::Container;
    }
    // « Awa - 12 décembre » : toujours une séance (photos dedans, seulement 02_SELECTION /
    // 04_LIVRAISON, ou encore vide), jamais un rangement.
    if project_date(&name_of(dir)).is_some() {
        return Role::Shoot;
    }
    match kind_in(&name_of(dir), month_seen) {
        Kind::Category(_) | Kind::Generic if dated => {
            if direct_media(dir) == 0 && named_subs(dir) >= 2 { Role::Container } else { Role::Shoot }
        }
        Kind::Category(c) => Role::Category(c),
        Kind::Generic | Kind::Year | Kind::Week => Role::Container,
        // Une session Capture One posée dans un mois ou une catégorie n'est pas une séance
        // nommée : on ne crée rien, elle reste « à ranger ».
        Kind::Work => Role::Work,
        Kind::Month => match named_subs(dir) {
            0 if direct_media(dir) > 0 => Role::Shoot,
            // « Juin » rangé dans AVRIL : un modèle, même si ses photos sont dans CaptureOne.
            0 if month_seen && has_media(dir, 4) => Role::Shoot,
            0 => Role::Container,
            1 if month_seen => Role::Shoot,
            _ => Role::Container,
        },
        // Le jour range les séances du jour (« 12 décembre/Awa ») ; seules des photos posées
        // directement dedans, sans dossier de client, en font une séance.
        Kind::Day => {
            if named_subs(dir) == 0 && direct_media(dir) > 0 { Role::Shoot } else { Role::Container }
        }
        Kind::Date | Kind::Mixed => {
            if direct_media(dir) == 0 && named_subs(dir) >= 2 { Role::Container } else { Role::Shoot }
        }
        // PERSO/Awa/2026/Awa - 12 décembre : « Awa » range les séances d'un modèle.
        Kind::Name if direct_media(dir) == 0 && subdirs(dir).iter().any(|s| classify(&name_of(s)) == Kind::Year) => Role::Container,
        Kind::Name => Role::Shoot,
    }
}

/// Rôle d'un dossier quelconque (pour « Suivre », « Faire choisir le client », les fiches
/// enregistrées) : on regarde les dossiers au-dessus pour savoir si un mois a été passé.
pub fn role(dir: &Path) -> Role {
    let month_seen = dir.ancestors().skip(1).take(4).any(|a| classify(&name_of(a)) == Kind::Month);
    role_in(dir, month_seen, dated_above(dir))
}

/// Ce dossier est-il parmi des retouches ou des exports déjà faits (PHOTOS RETOUCHEES/2026/Décembre/
/// « Awa - 12 décembre », LIVRAISON CLIENTS/Awa) ? Rend le nom de ce dossier de retouches.
pub fn in_exports(dir: &Path) -> Option<String> {
    dir.ancestors().map(name_of).find(|n| classify(n) == Kind::Generic && crate::drives::is_export_subdir(n))
}

/// Où vont ce mois-ci les photos retouchées de ce dossier : `PHOTOS RETOUCHEES/2026/Décembre` du même disque.
/// Le photographe range déjà à sa façon (« photo retouchée/Décembre ») : on suit la sienne. Rien n'est créé.
pub fn exports_month(dir: &Path, home: &Path, y: i32, m: u32) -> PathBuf {
    let disk = crate::drives::mounted().into_iter().map(|d| d.1).filter(|p| dir.starts_with(p) && !home.starts_with(p)).max_by_key(|p| p.components().count());
    let root = disk.unwrap_or_else(|| home.join(if cfg!(target_os = "windows") || home.join("Pictures").is_dir() { "Pictures" } else { "" }));
    month_in(&root, y, m)
}

fn month_in(root: &Path, y: i32, m: u32) -> PathBuf {
    let subs = |d: &Path| std::fs::read_dir(d).into_iter().flatten().flatten().filter(|e| e.path().is_dir()).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| !n.starts_with('.')).collect::<Vec<_>>();
    let layout = crate::drives::read_config(root).map(|c| c.layout);
    let own = |n: &String| {
        let f = fold(n);
        f.contains("retouch") && !f.contains("a retoucher") && !f.contains("video") && crate::drives::is_export_subdir(n)
    };
    let l = layout.clone().unwrap_or_default();
    let name = if layout.is_some() || root.join(l.exports(false)).is_dir() { l.exports(false).to_string() } else { subs(root).into_iter().find(own).unwrap_or_else(|| l.exports(false).into()) };
    let base = root.join(name);
    let (month, there) = (fold(crate::drives::MONTHS[(m - 1) as usize]), subs(&base));
    let same = |d: &Path| subs(d).into_iter().find(|n| classify(n) == Kind::Month && fold(n).contains(&month) && !fold(n).chars().collect::<String>().split(|c: char| !c.is_ascii_digit()).any(|w| w.len() == 4 && w != y.to_string()));
    let years = there.iter().any(|n| classify(n) == Kind::Year);
    // Des mois directement sous « photo retouchée », sans année : pareil pour celui-ci.
    let shelf = if !years && there.iter().any(|n| classify(n) == Kind::Month) { base } else { base.join(y.to_string()) };
    let month = same(&shelf).unwrap_or_else(|| crate::drives::layout_month_folder(&l, m));
    shelf.join(month)
}

/// Fiche de projet mal placée, d'après le nom seul (rapide : sert à chaque note posée).
/// Un mois n'est compté que s'il est rangé dans une catégorie ou une année.
pub fn misplaced_quick(dir: &Path) -> bool {
    // « Awa - 12 décembre », « Avril - 12 décembre », « Awa/PHOTOS/Shooting 1 » : un projet, jamais un rangement mal placé.
    if project_date(&name_of(dir)).is_some() || numbered(dir) {
        return false;
    }
    let under_month = dir.parent().is_some_and(|p| classify(&name_of(p)) == Kind::Month);
    match kind_in(&name_of(dir), under_month) {
        // « Mariage » sous une semaine : une séance (voir `role_in`).
        Kind::Category(_) | Kind::Generic => !dated_above(dir),
        Kind::Year | Kind::Week | Kind::Work => true,
        Kind::Day => role_in(dir, false, true) == Role::Container,
        // « Avril » avec ses photos dedans est une séance (comme dans `role_in`).
        Kind::Month => {
            dir.parent().is_some_and(|p| matches!(classify(&name_of(p)), Kind::Category(_) | Kind::Year)) && direct_media(dir) == 0
        }
        _ => false,
    }
}

/// Résultat d'un parcours : séances, fiches à retirer, dossiers de travail sans séance.
#[derive(Default, Debug)]
pub struct Found {
    /// (dossier de la séance, type de projet).
    pub shoots: Vec<(PathBuf, &'static str)>,
    /// Fiches `.planche.json` posées sur un rangement ou un dossier de travail.
    pub misplaced: Vec<PathBuf>,
    /// Session ou dossier de travail rangé directement dans un mois / une catégorie : « à ranger ».
    pub loose: Vec<PathBuf>,
}

/// Parcourt un dossier de rangement (une catégorie au départ).
pub fn walk(dir: &Path, cat: &'static str, month_seen: bool, dated: bool, depth: u32, out: &mut Found) {
    if crate::drives::off_limits_name(&name_of(dir)) {
        return;
    }
    let has_file = |d: &Path| d.join(crate::projects::FILE).exists();
    if has_file(dir) {
        out.misplaced.push(dir.to_path_buf());
    }
    if depth == 0 {
        return;
    }
    for d in subdirs(dir) {
        let kind = kind_in(&name_of(&d), month_seen);
        match role_in(&d, month_seen, dated) {
            Role::Category(c) => walk(&d, c, month_seen, dated, depth - 1, out),
            Role::Container => walk(&d, cat, month_seen || kind == Kind::Month, dated || is_time(&kind), depth - 1, out),
            Role::Work => {
                if has_file(&d) {
                    out.misplaced.push(d.clone());
                }
                out.loose.push(d);
            }
            Role::Shoot => {
                // Fiches posées sur les dossiers de travail de la séance (CaptureOne, DOT…).
                for w in work_below(&d, 2) {
                    if has_file(&w) {
                        out.misplaced.push(w);
                    }
                }
                out.shoots.push((d, cat));
            }
        }
    }
}

fn work_below(d: &Path, depth: u32) -> Vec<PathBuf> {
    let mut v = Vec::new();
    for s in subdirs(d) {
        if classify(&name_of(&s)) == Kind::Work {
            v.push(s.clone());
        }
        if depth > 1 {
            v.extend(work_below(&s, depth - 1));
        }
    }
    v
}

/// Quelques séances rangées sous un dossier, pour le message de refus.
pub fn shoots_below(dir: &Path) -> Vec<PathBuf> {
    let mut f = Found::default();
    let k = classify(&name_of(dir));
    walk(dir, "client", k == Kind::Month, is_time(&k) || dated_above(dir), 5, &mut f);
    f.shoots.into_iter().map(|(p, _)| p).collect()
}

pub fn label(d: &Path) -> String {
    name_of(d).trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_month_among_the_retouches() {
        let t = std::env::temp_dir().join(format!("s8-mois-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&t);
        let mk = |p: &str| std::fs::create_dir_all(t.join(p)).unwrap();
        mk("neuf");
        assert_eq!(month_in(&t.join("neuf"), 2026, 12), t.join("neuf/PHOTOS RETOUCHEES/2026/Décembre"));
        assert!(!t.join("neuf/PHOTOS RETOUCHEES").exists(), "rien n'est créé d'avance");
        mk("a/photo retouchée/Novembre");
        mk("a/photo retouchée/DECEMBRE");
        mk("a/A retoucher");
        assert_eq!(month_in(&t.join("a"), 2026, 12), t.join("a/photo retouchée/DECEMBRE"));
        assert_eq!(month_in(&t.join("a"), 2027, 1), t.join("a/photo retouchée/Janvier"));
        mk("b/PHOTO RETOUCHE/2025/12 - Décembre");
        mk("b/PHOTO RETOUCHE/2026/12 - Décembre");
        assert_eq!(month_in(&t.join("b"), 2026, 12), t.join("b/PHOTO RETOUCHE/2026/12 - Décembre"));
        assert_eq!(month_in(&t.join("b"), 2027, 12), t.join("b/PHOTO RETOUCHE/2027/Décembre"));
        let _ = std::fs::remove_dir_all(&t);
    }

    #[test]
    fn people_folders() {
        let t = std::env::temp_dir().join(format!("s8-personnes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&t);
        for p in ["CLIENTS/Awa/PHOTOS/Shooting 1/RAW", "CLIENTS/Awa/PHOTOS/Shooting 2 - DOT", "CLIENTS/Awa/VIDEOS/Tournage 1", "MODELES/Avril/PHOTOS/Shooting 1", "CLIENTS/dalia"] {
            std::fs::create_dir_all(t.join(p)).unwrap();
            std::fs::write(t.join(p).join("a.NEF"), b"x").unwrap();
        }
        let mut f = Found::default();
        walk(&t.join("CLIENTS"), "client", false, false, 6, &mut f);
        walk(&t.join("MODELES"), "perso", false, false, 6, &mut f);
        let got: Vec<String> = f.shoots.iter().map(|(p, c)| format!("{c} {}", p.strip_prefix(&t).unwrap().to_string_lossy().replace('\\', "/"))).collect();
        assert_eq!(got, ["client CLIENTS/Awa/PHOTOS/Shooting 1", "client CLIENTS/Awa/PHOTOS/Shooting 2 - DOT", "client CLIENTS/Awa/VIDEOS/Tournage 1", "client CLIENTS/dalia", "perso MODELES/Avril/PHOTOS/Shooting 1"]);
        assert!(f.misplaced.is_empty() && f.loose.is_empty());
        let one = t.join("MODELES/Avril/PHOTOS/Shooting 1");
        assert_eq!((title(&one), title(&t.join("CLIENTS/dalia"))), ("Avril".to_string(), "dalia".to_string()));
        assert!(!misplaced_quick(&one) && role(&one) == Role::Shoot && role(&t.join("CLIENTS/Awa")) == Role::Container);
        assert_eq!(classify("MODELES"), Kind::Category("perso"));
        assert_eq!((classify("Modeste"), classify("AYA MODEL")), (Kind::Name, Kind::Name));
        let _ = std::fs::remove_dir_all(&t);
    }

    #[test]
    fn names() {
        for m in ["aout", "Août", "JUIELLET", "FEFRIER", "SEMPTEMBRE", "Mars", "Octobre", "janvier", "Novembre", "decembre", "OCTOBRE", "12 - Décembre", "Décembre 2026", "MAI", "AVRIL"] {
            assert_eq!(classify(m), Kind::Month, "{m}");
        }
        for y in ["2025", "2026", " 2026 "] {
            assert_eq!(classify(y), Kind::Year, "{y}");
        }
        assert_eq!(classify("16:07:2026"), Kind::Date);
        assert_eq!(classify("2026-07-16"), Kind::Date);
        assert_eq!(classify("16-07-2026"), Kind::Date);
        assert_eq!(classify("Semaine 3 - 15 au 21 déc"), Kind::Week);
        assert_eq!(classify("PROJÀET PERSO"), Kind::Category("perso"));
        assert_eq!(classify("PROJET PERSO"), Kind::Category("perso"));
        assert_eq!(classify("CLIENT"), Kind::Category("client"));
        assert_eq!(classify("CLIENTS"), Kind::Category("client"));
        assert_eq!(classify("WEDDING"), Kind::Category("mariage"));
        assert_eq!(classify("MARIAGES"), Kind::Category("mariage"));
        assert_eq!(classify("ÉVÉNEMENTS"), Kind::Category("evenement"));
        assert_eq!(classify("Anniversaires"), Kind::Category("evenement"));
        assert_eq!(classify("LIVRAISON CLIENTS"), Kind::Generic);
        assert_eq!(classify("PHOTO RETOUCHE "), Kind::Generic);
        assert_eq!(classify("PHOTOS"), Kind::Generic);
        assert_eq!(classify("VIDEO"), Kind::Generic);
        for w in ["CaptureOne", "Cache", "Settings153", "Proxies", "Ori_Evoto", "Ori_Evoto3", "ARETOUCHER3444", "À RETOUCHER", "Sélection", "SELECTION", "jpg", "RAW", "RAF", "BRUT", "ext", "photos sélectionnées", "photos sélectionnées numéro 2", "100SIXTN", "101SIXTN", "DCIM", "CIVIL", "DOT", "01_RAW", "02_SELECTION", "03_RETOUCHE", "04_LIVRAISON", "SELECTION CLIENT AWA", "SELECTION CLIENT MARIAGE KOUAMÉ & AMA", "SELECTION CLIENT AVRIL", "Sélection client Awa Koné"] {
            assert_eq!(classify(w), Kind::Work, "{w}");
        }
        for n in ["dalia", "anta", "anya", "JAMANAH", "SELECTIONS DUCHESSE", "Darling", "Darling - Sélection 1 RAW", "KENNEDY`S  EXPORT", "darling1", "Ivorianne", "VIVIANNE", "ELVIS MODEL ", "LAPKA ", "ASSANDI MARIAGE SHOOT", "Shooting perso - Awa", "Mariage Kouamé & Awa", "AXELLE SANOGO", "SELECTIONS MARIAGE", "Juliette", "Aurel"] {
            assert_eq!(classify(n), Kind::Name, "{n}");
        }
        assert_eq!(classify("anv juillet"), Kind::Mixed);
        assert_eq!(classify("Mariage Kouamé 2026"), Kind::Name);
        assert_eq!(classify("MR KOBAYASHY 2026"), Kind::Name);
    }

    #[test]
    fn day_names() {
        for d in ["12 décembre", "05 Décembre", "5 déc", " 1 août ", "31 janvier", "12  decembre"] {
            assert_eq!(classify(d), Kind::Day, "{d}");
        }
        for m in ["12 - Décembre", "Décembre", "Décembre 2026", "12-décembre"] {
            assert_eq!(classify(m), Kind::Month, "{m}");
        }
        assert_ne!(classify("32 décembre"), Kind::Day);
        assert_ne!(classify("123 décembre"), Kind::Day);
        assert_ne!(classify("12 décembre Awa"), Kind::Day);
        // Sous un mois, les autres écritures d'un jour sont des jours.
        for d in ["12-décembre", "12 déc.", "12 décembre 2026", "1er décembre", "12 - Décembre", "5 decembre"] {
            assert_eq!(kind_in(d, true), Kind::Day, "{d}");
            assert!(day_of(d).is_some(), "{d}");
        }
        assert_eq!(day_of("1er décembre"), Some((1, 12)));
        assert_eq!(day_of("05 août"), Some((5, 8)));
        // Hors d'un mois, « 12 - Décembre » reste le mois de l'ancienne arborescence.
        assert_eq!(kind_in("12 - Décembre", false), Kind::Month);
        assert_eq!(kind_in("Décembre 2026", true), Kind::Month);
        assert_eq!(day_of("12 décembre Awa"), None);
        assert_eq!(day_of("40 décembre"), None);
    }

    #[test]
    fn project_date_names() {
        assert_eq!(project_date("Awa - 12 décembre"), Some(("Awa".into(), 12, 12)));
        assert_eq!(project_date("Mariage Kouamé & Ama - 16 mai"), Some(("Mariage Kouamé & Ama".into(), 16, 5)));
        assert_eq!(project_date("Shooting perso - Awa - 05 décembre"), Some(("Shooting perso - Awa".into(), 5, 12)));
        assert_eq!(project_date("Awa - 1er août"), Some(("Awa".into(), 1, 8)));
        for n in ["12 - Décembre", "Semaine 3 - 15 au 21 déc", "2026 - 12 décembre", "Awa", "12 décembre", "Shooting perso - Awa", "Awa - 12 décembre 2026", "Awa - 40 décembre", " - 12 décembre", "02_SELECTION - 12 décembre", "Décembre 2026 - 12 décembre", "12 Décembre - 14 décembre"] {
            assert_eq!(project_date(n), None, "{n}");
        }
        assert_eq!(project_date("SELECTION - 06 décembre"), Some(("SELECTION".into(), 6, 12)));
        assert_eq!(project_date("Awa - 12 décembre (2)"), Some(("Awa".into(), 12, 12)));
        // Prénom qui est aussi un mois : c'est bien un projet.
        for (n, b) in [("Avril - 12 décembre", "Avril"), ("Maï - 05 mai", "Maï"), ("Juin - 01 juin", "Juin")] {
            assert_eq!(project_date(n).map(|p| p.0), Some(b.to_string()), "{n}");
        }
    }

    #[test]
    fn trailing_dates() {
        let td = |n: &str| trailing_date(n).map(|t| (t.base, t.day, t.month, t.year, t.exact));
        assert_eq!(td("Awa - 12 décembre"), Some(("Awa".into(), 12, 12, None, true)));
        assert_eq!(td("Mariage Kouamé - 12 décembre 2026"), Some(("Mariage Kouamé".into(), 12, 12, Some(2026), true)));
        assert_eq!(td("Awa - 5 déc"), Some(("Awa".into(), 5, 12, None, true)));
        assert_eq!(td("Awa 12 décembre"), Some(("Awa".into(), 12, 12, None, false)));
        assert_eq!(td("Awa le 12 décembre"), Some(("Awa".into(), 12, 12, None, false)));
        assert_eq!(td("Séance du 2023-02-02"), Some(("Séance".into(), 2, 2, Some(2023), true)));
        assert_eq!(td("Awa 12/12/2026"), Some(("Awa".into(), 12, 12, Some(2026), true)));
        for n in ["Awa", "Shooting perso - Awa", "12 décembre", "2026 - 12 décembre", "Anniversaire 15 ans", "Awa - 40 décembre", "Mariage 2026"] {
            assert!(trailing_date(n).is_none(), "{n}");
        }
    }

    #[test]
    fn client_date_folders_are_shoots() {
        let t = std::env::temp_dir().join(format!("s8-client-date-{}", std::process::id()));
        let _ = fs::remove_dir_all(&t);
        let cat = t.join("PHOTOS/CLIENTS");
        let month = cat.join("2026/Décembre");
        // Photos directement dedans.
        let awa = month.join("Awa - 12 décembre");
        fs::create_dir_all(awa.join("02_SELECTION")).unwrap();
        fs::create_dir_all(awa.join("04_LIVRAISON")).unwrap();
        fs::write(awa.join("DSC_1.NEF"), b"x").unwrap();
        // Seulement les dossiers de travail (sélection du client copiée, livraison).
        let kof = month.join("Koffi - 14 décembre");
        fs::create_dir_all(kof.join("02_SELECTION")).unwrap();
        fs::create_dir_all(kof.join("04_LIVRAISON")).unwrap();
        fs::write(kof.join("02_SELECTION/DSC_2.NEF"), b"x").unwrap();
        fs::write(kof.join("04_LIVRAISON/DSC_2.jpg"), b"x").unwrap();
        // Encore vide (créé pour le shooting en connecté).
        let empty = month.join("Mariage Kouamé & Ama - 20 décembre");
        fs::create_dir_all(empty.join("02_SELECTION")).unwrap();
        let bare = month.join("Yao - 21 décembre");
        fs::create_dir_all(&bare).unwrap();
        // Deux personnes dans un même projet : toujours une séance, pas un rangement.
        let two = month.join("Famille Bamba - 22 décembre");
        for who in ["Papa", "Maman"] {
            fs::create_dir_all(two.join(who)).unwrap();
            fs::write(two.join(who).join("IMG.JPG"), b"x").unwrap();
        }
        // Cliente dont le prénom est un mois : séance même vide ou avec seulement 02_SELECTION.
        let avril = month.join("Avril - 12 décembre");
        fs::create_dir_all(avril.join("02_SELECTION")).unwrap();
        let juin = month.join("Juin - 13 décembre");
        fs::create_dir_all(&juin).unwrap();
        for d in [&avril, &juin] {
            assert_eq!(role(d), Role::Shoot, "{}", d.display());
            assert!(!misplaced_quick(d), "{}", d.display());
        }
        fs::remove_dir_all(&avril).unwrap();
        fs::remove_dir_all(&juin).unwrap();
        for d in [&awa, &kof, &empty, &bare, &two] {
            assert_eq!(role(d), Role::Shoot, "{}", d.display());
            assert!(!misplaced_quick(d), "{}", d.display());
        }
        // Le mois reste un rangement, et ses dossiers de travail ne sont pas des séances.
        assert_eq!(role(&month), Role::Container);
        assert!(misplaced_quick(&month));
        assert_eq!(role(&awa.join("02_SELECTION")), Role::Work);
        let found = shoots_of(&cat);
        assert_eq!(found, ["Awa - 12 décembre", "Famille Bamba - 22 décembre", "Koffi - 14 décembre", "Mariage Kouamé & Ama - 20 décembre", "Yao - 21 décembre"]);
        // Un seul projet dans le mois : le mois reste un rangement.
        let solo = cat.join("2025/Mars/Ama - 03 mars");
        fs::create_dir_all(&solo).unwrap();
        fs::write(solo.join("DSC_1.NEF"), b"x").unwrap();
        assert_eq!(role(&cat.join("2025/Mars")), Role::Container);
        assert!(shoots_of(&cat).contains(&"Ama - 03 mars".to_string()));
        // Anciens formats à côté : toujours reconnus.
        let old = cat.join("2024/12 - Décembre/Semaine 3 - 15 au 21 déc/Lapka");
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("DSC_1.NEF"), b"x").unwrap();
        let mid = cat.join("2026/Novembre/12 novembre/Jj");
        fs::create_dir_all(&mid).unwrap();
        fs::write(mid.join("DSC_1.NEF"), b"x").unwrap();
        let found = shoots_of(&cat);
        assert!(found.contains(&"Lapka".to_string()) && found.contains(&"Jj".to_string()), "{found:?}");
        assert!(!found.contains(&"12 novembre".to_string()), "{found:?}");
        let _ = fs::remove_dir_all(&t);
    }

    /// Mariage rangé par client : une séance, quels que soient ses sous-dossiers. Les retouches, à
    /// part, portent les mêmes noms mais ne sont jamais des projets.
    #[test]
    fn wedding_by_client_is_one_shoot_and_retouches_are_not() {
        let t = std::env::temp_dir().join(format!("s8-stella-{}", std::process::id()));
        let _ = fs::remove_dir_all(&t);
        let put = |rel: &str| { let p = t.join(rel); fs::create_dir_all(p.parent().unwrap()).unwrap(); fs::write(p, b"x").unwrap(); };
        for f in ["DOT/DSC_1.NEF", "CIVIL/DSC_1.NEF", "RAF/jour 1/DSC_9.NEF", "02_SELECTION/DSC_1.NEF"] {
            put(&format!("PHOTOS/MARIAGES/2026/Stella/{f}"));
        }
        fs::create_dir_all(t.join("PHOTOS/MARIAGES/2026/Mariam/02_SELECTION")).unwrap();
        put("PHOTOS RETOUCHEES/2026/Décembre/Awa - 12 décembre/DSC_1.jpg");
        put("PHOTO RETOUCHE/CLIENT/Décembre/Awa/DSC_1.jpg");
        let cat = t.join("PHOTOS/MARIAGES");
        let stella = cat.join("2026/Stella");
        assert_eq!(role(&stella), Role::Shoot);
        assert!(!misplaced_quick(&stella) && in_exports(&stella).is_none());
        assert_eq!(role(&cat.join("2026")), Role::Container);
        assert_eq!(shoots_of(&cat), ["Mariam", "Stella"]);
        // Une fiche posée sur Stella n'est pas réparée, et ses sous-dossiers ne se suivent pas à part.
        fs::write(stella.join(crate::projects::FILE), b"{\"id\":\"s\"}").unwrap();
        let mut f = Found::default();
        walk(&cat, "mariage", false, false, 6, &mut f);
        assert!(f.misplaced.is_empty(), "{f:?}");
        assert!(crate::projects::check_trackable(&stella.join("DOT")).is_err());
        // Les retouches : refusées, avec une explication, et jamais trouvées toutes seules.
        for d in ["PHOTOS RETOUCHEES/2026/Décembre/Awa - 12 décembre", "PHOTO RETOUCHE/CLIENT/Décembre/Awa"] {
            let e = crate::projects::check_trackable(&t.join(d)).unwrap_err();
            assert!(e.contains("retouch"), "{e}");
        }
        let _ = fs::remove_dir_all(&t);
    }

    fn shoots_of(cat: &Path) -> Vec<String> {
        let mut f = Found::default();
        walk(cat, "client", false, false, 8, &mut f);
        let mut v: Vec<String> = f.shoots.iter().map(|(p, _)| label(p)).collect();
        v.sort();
        v
    }

    #[test]
    fn day_tree_shoots() {
        let t = std::env::temp_dir().join(format!("s8-day-shoots-{}", std::process::id()));
        let _ = fs::remove_dir_all(&t);
        let cat = t.join("PHOTOS/CLIENTS");
        let month = cat.join("2026/Décembre");
        // Un client dans le jour : la séance est le client.
        let jj = month.join("12 décembre/Jj");
        fs::create_dir_all(&jj).unwrap();
        fs::write(jj.join("DSC_1.NEF"), b"x").unwrap();
        // Deux clients le même jour.
        for n in ["Awa", "Kouamé"] {
            let d = month.join("14 décembre").join(n);
            fs::create_dir_all(&d).unwrap();
            fs::write(d.join("DSC_1.NEF"), b"x").unwrap();
        }
        // Photos posées directement dans le jour : le jour est la séance.
        let loose = month.join("05 décembre");
        fs::create_dir_all(&loose).unwrap();
        fs::write(loose.join("DSC_9.NEF"), b"x").unwrap();
        assert_eq!(shoots_of(&cat), ["05 décembre", "Awa", "Jj", "Kouamé"]);
        assert_eq!(role(&month.join("12 décembre")), Role::Container);
        assert_eq!(role(&jj), Role::Shoot);
        assert_eq!(role(&loose), Role::Shoot);
        assert!(misplaced_quick(&month.join("12 décembre")));
        assert!(!misplaced_quick(&loose));
        assert!(!misplaced_quick(&jj));
        // Jour écrit autrement (« 12-décembre », « 1er décembre ») : le client reste la séance.
        for (day, who) in [("16-décembre", "Bintou"), ("1er décembre", "Sali"), ("18 déc.", "Yao")] {
            let d = month.join(day).join(who);
            fs::create_dir_all(&d).unwrap();
            fs::write(d.join("DSC_1.NEF"), b"x").unwrap();
            assert_eq!(role(&month.join(day)), Role::Container, "{day}");
            assert_eq!(role(&d), Role::Shoot, "{who}");
        }
        let found = shoots_of(&cat);
        for who in ["Bintou", "Sali", "Yao"] {
            assert!(found.contains(&who.to_string()), "{found:?}");
        }
        assert!(!found.iter().any(|f| f.contains("décembre") && f != "05 décembre"), "{found:?}");
        // Ancienne arborescence : « 12 - Décembre » reste un mois, la semaine un rangement.
        let old = cat.join("2025/12 - Décembre/Semaine 3 - 15 au 21 déc/Lapka");
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("DSC_1.NEF"), b"x").unwrap();
        assert!(shoots_of(&cat).contains(&"Lapka".to_string()));
        let _ = fs::remove_dir_all(&t);
    }

    /// « Week-end Assinie », « Semaine de la mode » : des séances, retrouvées une fois rangées.
    #[test]
    fn week_words_in_a_client_name_are_a_shoot() {
        for n in ["Week-end Assinie", "Weekend à Bassam", "Semaine de la mode", "Semaine de la mode - 12 décembre"] {
            assert_ne!(classify(n), Kind::Week, "{n}");
        }
        for n in ["Semaine 3", "Semaine 3 - 15 au 21 déc", "Week 2", "Semaine", "Semaine du 15 décembre"] {
            assert_eq!(classify(n), Kind::Week, "{n}");
        }
        let t = std::env::temp_dir().join(format!("s8-semaine-mode-{}", std::process::id()));
        let _ = fs::remove_dir_all(&t);
        for n in ["PHOTOS/EVENEMENTS/2026/Semaine de la mode", "PHOTOS/MARIAGES/2026/Week-end Assinie"] {
            let d = t.join(n);
            fs::create_dir_all(&d).unwrap();
            fs::write(d.join("DSC_1.NEF"), b"x").unwrap();
            crate::projects::save(&d, &crate::projects::Project { id: n.into(), ..Default::default() }).unwrap();
            assert!(!misplaced_quick(&d), "{n}");
            assert_eq!(crate::projects::find_root(&d.join("DSC_1.NEF")), Some(d.clone()));
            let mut found = Vec::new();
            crate::projects::find_projects(&t.join("PHOTOS"), 6, &mut found);
            assert!(found.contains(&d), "{n} : {found:?}");
        }
        let _ = fs::remove_dir_all(&t);
    }
}

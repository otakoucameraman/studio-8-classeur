//! « Range comme moi » : où le photographe met d'habitude ses séances sur CE disque.
//!
//! Deux sources, dans cet ordre :
//! 1. ce qu'il a montré : le dossier choisi à la main lors d'une copie est retenu dans la fiche du disque ;
//! 2. ce qu'on voit : `MR KOBAYASHY 2026/CLIENT/decembre/anya` répété mois après mois est une habitude.
//!
//! Le mois et l'année suivent la date du shooting, écrits comme ses autres dossiers (« decembre »,
//! « OCTOBRE »). Ici on ne fait que lire : rien n'est créé.

use crate::drives::{self, DriveConfig, Layout};
use crate::shoots::{self, fold, Found, Kind};
use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};

/// Place montrée par le photographe, retenue dans la fiche du disque.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Habit {
    pub category: String,
    pub video: bool,
    /// Dossier qui a reçu le dossier de la séance, depuis la racine du disque (barres « / »).
    /// Vide : le rangement de Studio 8 a été préféré.
    pub parent: String,
    /// Année et mois de la séance rangée là : ils changent avec la date de la suivante.
    pub year: i32,
    pub month: u32,
    /// « Awa - 12 décembre » plutôt que « Awa ».
    pub dated: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub parent: PathBuf,
    pub dated: bool,
    /// Montré à la main (sinon : vu sur le disque).
    pub shown: bool,
}

fn name(d: &Path) -> String {
    d.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn is_video(n: &str) -> bool {
    let f = fold(n);
    ["video", "film", "rushes"].iter().any(|w| f.contains(w))
}

/// Année écrite dans un nom de dossier (« 2026 », « MR KOBAYASHY 2026 »).
fn year_in(n: &str) -> Option<i32> {
    n.split(|c: char| !c.is_ascii_digit()).filter(|w| w.len() == 4 && (w.starts_with("19") || w.starts_with("20"))).find_map(|w| w.parse().ok())
}

fn month_in(n: &str) -> Option<u32> {
    (shoots::classify(n) == Kind::Month).then(|| shoots::month_of(n)).flatten()
}

/// Nom d'un nouveau dossier de mois, écrit comme ses voisins : casse, accents, numéro devant, année.
fn month_like(m: u32, y: i32, others: &[String]) -> String {
    let full = drives::MONTHS[(m - 1) as usize];
    let word = |n: &String| n.split(|c: char| !c.is_alphabetic()).find(|w| w.len() > 2).unwrap_or("").to_string();
    let words: Vec<String> = others.iter().map(word).filter(|w| !w.is_empty()).collect();
    let upper = words.iter().filter(|w| w.chars().all(char::is_uppercase)).count();
    let lower = words.iter().filter(|w| w.chars().all(char::is_lowercase)).count();
    let capital = words.len() - upper - lower;
    // Seuls février, août et décembre portent un accent : sans l'un d'eux, on ne sait pas.
    let accented = others.iter().filter(|n| month_in(n).is_some_and(|x| [2, 8, 12].contains(&x))).collect::<Vec<_>>();
    let plain = !accented.is_empty() && accented.iter().all(|n| n.is_ascii());
    let mut w = full.to_string();
    if plain {
        let f = fold(&w);
        w = f[..1].to_uppercase() + &f[1..];
    }
    if upper > lower && upper >= capital {
        w = w.to_uppercase();
    } else if lower >= upper && lower > capital {
        w = w.to_lowercase();
    }
    // « 12 - Décembre », « 12_DECEMBRE ».
    let front = |n: &String| {
        let end = n.find(|c: char| c.is_alphabetic())?;
        let head = &n[..end];
        let num: String = head.chars().take_while(char::is_ascii_digit).collect();
        (!num.is_empty() && num.parse::<u32>().ok() == month_in(n)).then(|| (num.len(), head[num.len()..].to_string()))
    };
    if let Some((len, sep)) = others.iter().rev().find_map(front) {
        w = if len > 1 { format!("{m:02}{sep}{w}") } else { format!("{m}{sep}{w}") };
    }
    if !others.is_empty() && others.iter().all(|n| year_in(n).is_some()) {
        w = format!("{w} {y}");
    }
    w
}

/// La même place pour une autre date : l'année et le mois changent, le reste non.
fn renew(root: &Path, rel: &Path, from: (i32, u32), to: (i32, u32)) -> PathBuf {
    let (mut cur, mut old) = (root.to_path_buf(), root.to_path_buf());
    let parts: Vec<String> = rel.components().filter_map(|c| match c { Component::Normal(c) => Some(c.to_string_lossy().into_owned()), _ => None }).collect();
    // « MR KOBAYASHY 2026/PERSO/2025 » : seule l'année la plus profonde est celle des séances.
    let year_at = parts.iter().rposition(|n| year_in(n) == Some(from.0));
    for (i, n) in parts.iter().enumerate() {
        if month_in(n) == Some(from.1) {
            let same = |d: &PathBuf| month_in(&name(d)) == Some(to.1) && year_in(&name(d)).is_none_or(|y| y == to.0);
            let here = shoots::subdirs(&cur);
            // Deux « juillet » (JUIELLET, juillet) : celui qui a le plus de séances.
            let found = here.iter().filter(|d| same(d)).max_by_key(|d| shoots::subdirs(d).len());
            let next = match found {
                Some(d) => name(d),
                None => {
                    let months = |v: Vec<PathBuf>| v.iter().map(|d| name(d)).filter(|n| month_in(n).is_some()).collect::<Vec<_>>();
                    let mut others = months(here);
                    if others.is_empty() {
                        others = months(shoots::subdirs(&old));
                    }
                    if others.is_empty() {
                        others.push(n.clone());
                    }
                    month_like(to.1, to.0, &others)
                }
            };
            cur.push(next);
        } else if from.0 != to.0 && year_at == Some(i) {
            cur.push(n.replace(&from.0.to_string(), &to.0.to_string()));
        } else {
            cur.push(n);
        }
        old.push(n);
    }
    cur
}

/// Dossiers de rangement du photographe (hors de l'arborescence de Studio 8) : (dossier, type, vidéo).
fn containers(root: &Path, l: &Layout) -> Vec<(PathBuf, Option<&'static str>, bool)> {
    let ours: Vec<PathBuf> = l.categories.iter().flat_map(|c| [root.join(&l.photos).join(&c.folder), root.join(&l.videos).join(&c.folder)]).collect();
    let mine = |d: &Path| ours.iter().any(|o| fold(&o.to_string_lossy()) == fold(&d.to_string_lossy()));
    let mut out = Vec::new();
    let mut todo = vec![(root.to_path_buf(), 0, false)];
    while let Some((dir, depth, video)) = todo.pop() {
        for d in shoots::subdirs(&dir) {
            let n = name(&d);
            // Retouches et livraisons : jamais la place d'une carte mémoire.
            if mine(&d) || drives::is_export_subdir(&n) || n.starts_with('$') || fold(&n) == "system volume information" {
                continue;
            }
            let v = video || is_video(&n);
            match shoots::classify(&n) {
                Kind::Category(c) => out.push((d, Some(c), v)),
                k @ (Kind::Generic | Kind::Year | Kind::Name) => {
                    if k == Kind::Generic && v && fold(&d.to_string_lossy()) != fold(&root.join(&l.videos).to_string_lossy()) {
                        out.push((d.clone(), None, true));
                    }
                    // « MR KOBAYASHY 2026 » : un nom, seulement à la racine (ailleurs c'est une séance).
                    if depth < 2 && (k != Kind::Name || depth == 0) {
                        todo.push((d, depth + 1, v));
                    }
                }
                _ => {}
            }
        }
    }
    out
}

struct Seen {
    parent: PathBuf,
    count: usize,
    dated: bool,
}

/// L'habitude d'un dossier de rangement : la forme la plus fréquente (mois, année/mois, direct).
fn habit_of(dir: &Path, cat: &'static str) -> Option<Seen> {
    let mut f = Found::default();
    shoots::walk(dir, cat, false, false, 4, &mut f);
    let shape = |p: &Path| p.strip_prefix(dir).map(|r| r.iter().map(|c| match shoots::classify(&c.to_string_lossy()) {
        Kind::Month => 'm',
        Kind::Year => 'a',
        Kind::Day | Kind::Date | Kind::Week => 'j',
        _ => 'x',
    }).collect::<String>()).unwrap_or_default();
    let parents: Vec<(PathBuf, String, bool)> = f.shoots.iter()
        .filter_map(|(s, _)| s.parent().map(|p| (p.to_path_buf(), shape(p), shoots::project_date(&name(s)).is_some())))
        .filter(|(_, s, _)| s.chars().all(|c| c == 'm' || c == 'a'))
        .collect();
    let best = ["am", "ma", "m", "a", ""].into_iter().map(|s| (parents.iter().filter(|p| p.1 == s).count(), s)).max_by_key(|(n, _)| *n)?;
    // Un seul dossier n'est pas une habitude.
    if best.0 < 2 {
        return None;
    }
    let same: Vec<_> = parents.iter().filter(|p| p.1 == best.1).collect();
    let when = |p: &Path| {
        let r = p.strip_prefix(dir).unwrap_or(p);
        (r.iter().find_map(|c| year_in(&c.to_string_lossy())).unwrap_or(0), r.iter().find_map(|c| month_in(&c.to_string_lossy())).unwrap_or(0))
    };
    let parent = same.iter().map(|p| &p.0).max_by_key(|p| when(p))?.clone();
    Some(Seen { parent, count: best.0, dated: same.iter().filter(|p| p.2).count() * 2 > same.len() })
}

fn when_of(rel: &Path, default: (i32, u32)) -> (i32, u32) {
    let names = || rel.iter().map(|c| c.to_string_lossy().into_owned());
    // L'année la plus précise est la plus profonde (« MR KOBAYASHY 2026/PERSO/2025 »).
    (names().filter_map(|n| year_in(&n)).last().unwrap_or(default.0), names().find_map(|n| month_in(&n)).unwrap_or(default.1))
}

/// Où ranger une séance de ce type sur ce disque, comme le photographe. `None` : pas d'habitude,
/// ou le rangement de Studio 8 est (devenu) le sien.
pub fn place(root: &Path, cfg: &DriveConfig, cat: &str, video: bool, y: i32, m: u32) -> Option<Place> {
    // Rangé par nom : chaque personne a sa place, il n'y a plus d'habitude à suivre.
    if cfg.layout.tree() == drives::Tree::Nom {
        return None;
    }
    if let Some(h) = cfg.habits.iter().find(|h| h.category == cat && h.video == video) {
        if h.parent.is_empty() {
            return None;
        }
        return Some(Place { parent: renew(root, Path::new(&h.parent), (h.year, h.month), (y, m)), dated: h.dated, shown: true });
    }
    seen(root, &cfg.layout, cat, video, y, m)
}

fn seen(root: &Path, l: &Layout, cat: &str, video: bool, y: i32, m: u32) -> Option<Place> {
    let all = containers(root, l);
    let key = l.categories.iter().map(|c| c.key.as_str()).find(|k| *k == cat)?;
    let best = |want: &str| all.iter().filter(|(_, c, v)| *v == video && *c == Some(match want { "mariage" => "mariage", "perso" => "perso", "evenement" => "evenement", _ => "client" }))
        .filter_map(|(d, c, _)| habit_of(d, c.unwrap_or("client"))).max_by_key(|s| s.count);
    let mut found = best(key);
    // Pas encore de dossier pour ce type : à côté de ses clients, pas dans une arborescence de plus.
    let mut beside = None;
    if found.is_none() && !video && key == "evenement" {
        found = best("client");
        beside = found.as_ref().and_then(|_| l.category(key)).map(|c| c.folder);
    }
    // « VIDEO/LINE », « VIDEO/MODELS » : un dossier de vidéos sans type.
    if found.is_none() && video {
        found = all.iter().filter(|(_, c, v)| *v && c.is_none()).filter_map(|(d, ..)| habit_of(d, "client")).max_by_key(|s| s.count);
    }
    let found = found?;
    // Studio 8 range déjà l'essentiel de ce type ici : c'est devenu l'habitude.
    let ours = l.category(cat).map(|c| {
        let mut f = Found::default();
        shoots::walk(&root.join(if video { &l.videos } else { &l.photos }).join(&c.folder), "client", false, false, 5, &mut f);
        f.shoots.len()
    }).unwrap_or(0);
    if ours > found.count {
        return None;
    }
    let mut rel = found.parent.strip_prefix(root).ok()?.to_path_buf();
    if let Some(folder) = beside {
        rel = rel.iter().map(|c| if matches!(shoots::classify(&c.to_string_lossy()), Kind::Category(_)) { folder.clone().into() } else { c.to_os_string() }).collect();
    }
    Some(Place { parent: renew(root, &rel, when_of(&rel, (y, m)), (y, m)), dated: found.dated, shown: false })
}

/// Son dossier de retouches (« PHOTO RETOUCHE /decembre ») pour ce mois, s'il en tient un.
pub fn exports_place(root: &Path, l: &Layout, video: bool, y: i32, m: u32) -> Option<PathBuf> {
    let mut best: Option<Seen> = None;
    for top in std::iter::once(root.to_path_buf()).chain(shoots::subdirs(root)) {
        for d in shoots::subdirs(&top) {
            let n = name(&d);
            let ours = [&l.photo_exports, &l.video_exports].iter().any(|e| d == root.join(e));
            // « LIVRAISON CLIENTS » : ce qui part chez le client, pas ses retouches.
            if ours || !drives::is_export_subdir(&n) || is_video(&n) != video || fold(&n).contains("livr") || shoots::classify(&n) != Kind::Generic {
                continue;
            }
            if let Some(s) = habit_of(&d, "client").filter(|s| best.as_ref().is_none_or(|b| s.count > b.count)) {
                best = Some(s);
            }
        }
    }
    let rel = best?.parent.strip_prefix(root).ok()?.to_path_buf();
    Some(renew(root, &rel, when_of(&rel, (y, m)), (y, m)))
}

/// Retient la place choisie à la main (`parent` vide : le rangement de Studio 8).
pub fn learn(root: &Path, cat: &str, video: bool, parent: &str, (year, month): (i32, u32), dated: bool) {
    let Some(mut cfg) = drives::read_config(root) else { return };
    let h = Habit { category: cat.into(), video, parent: parent.replace('\\', "/"), year, month, dated };
    if cfg.habits.contains(&h) {
        return;
    }
    cfg.habits.retain(|x| !(x.category == cat && x.video == video));
    cfg.habits.push(h);
    // La copie est faite : ne pas retenir l'habitude n'est pas une erreur.
    let _ = drives::write_config(root, &cfg);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Tmp(PathBuf);
    impl Tmp {
        fn path(&self) -> &Path { &self.0 }
    }
    impl Drop for Tmp {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }
    fn tmp(n: &str) -> Tmp {
        let d = std::env::temp_dir().join(format!("s8-habitudes-{n}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        Tmp(d)
    }

    /// Le disque Kobayashi, tel que son photographe le range.
    pub(crate) fn kobayashi(root: &Path) -> DriveConfig {
        let k = "MR KOBAYASHY 2026";
        for d in [
            "CLIENT/JUIELLET/x1", "CLIENT/anv juillet/JANNAH", "CLIENT/aout/dalia/CaptureOne", "CLIENT/aout/anta", "CLIENT/SEPTEMBRE/ext", "CLIENT/OCTOBRE/Delice",
            "CLIENT/Novembre/Darling", "CLIENT/decembre/anya", "CLIENT/decembre/JAMANAH", "CLIENT/decembre/SELECTION", "CLIENT/decembre/ORNELA LAVRY",
            "PROJÀET PERSO/2025/octobre/FATIM", "PROJÀET PERSO/2025/octobre/loiseau", "PROJÀET PERSO/2026/DECEMBRE/Lyne", "PROJÀET PERSO/2026/NOVEMBRE/prisca",
            "PROJÀET PERSO/2026/Octobre/celia", "PROJÀET PERSO/2026/SEMPTEMBRE/ketya", "PROJÀET PERSO/2026/FEFRIER/NIKA",
            "WEDDING/ASSANDI MARIAGE SHOOT/02_SELECTION", "WEDDING/BOGUIFO/Musique", "WEDDING/LAPKA /DOT", "VIDEO/LINE", "VIDEO/MODELS", "SEDJRAU/MACRO/16:07:2026",
            "LIVRAISON CLIENTS/KENNEDYS/VIDEO", "PHOTO RETOUCHE /decembre/anya", "PHOTO RETOUCHE /decembre/stella", "PHOTO RETOUCHE /aout/anta", "PHOTO RETOUCHE /LIVRABLE JOSEY/DJI",
        ] {
            // Windows n'accepte pas un dossier qui finit par une espace.
            let d = root.join(k).join(if cfg!(windows) { d.replace(':', "-").replace(" /", "/") } else { d.replace(':', "-") });
            fs::create_dir_all(&d).unwrap();
            fs::write(d.join("DSC_1.NEF"), b"x").unwrap();
        }
        // Ce que Studio 8 a créé à côté.
        fs::create_dir_all(root.join("PHOTOS/CLIENTS/2026/Décembre/Maïga - 22 décembre")).unwrap();
        fs::create_dir_all(root.join("PHOTOS RETOUCHEES/2026/Décembre/ASSANDI - 12 décembre")).unwrap();
        drives::register(root, "MRKOBAYASHI", "archive").unwrap()
    }

    fn at(root: &Path, c: &DriveConfig, cat: &str, video: bool, y: i32, m: u32) -> String {
        place(root, c, cat, video, y, m).map(|p| p.parent.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/")).unwrap_or_default()
    }

    #[test]
    fn follows_the_photographer() {
        let t = tmp("photographe");
        let c = kobayashi(t.path());
        let a = |cat, v, y, m| at(t.path(), &c, cat, v, y, m);
        assert_eq!(a("client", false, 2026, 12), "MR KOBAYASHY 2026/CLIENT/decembre");
        assert_eq!(a("client", false, 2026, 7), "MR KOBAYASHY 2026/CLIENT/JUIELLET");
        assert_eq!(a("perso", false, 2026, 12), "MR KOBAYASHY 2026/PROJÀET PERSO/2026/DECEMBRE");
        assert_eq!(a("perso", false, 2026, 6), "MR KOBAYASHY 2026/PROJÀET PERSO/2026/JUIN");
        assert_eq!(a("perso", false, 2025, 10), "MR KOBAYASHY 2026/PROJÀET PERSO/2025/octobre");
        assert_eq!(a("mariage", false, 2026, 12), "MR KOBAYASHY 2026/WEDDING");
        assert_eq!(a("client", true, 2026, 12), "MR KOBAYASHY 2026/VIDEO");
        assert_eq!(a("evenement", false, 2026, 12), "MR KOBAYASHY 2026/EVENEMENTS/decembre");
        assert_eq!(a("client", false, 2027, 1), "MR KOBAYASHY 2027/CLIENT/JANVIER");
        assert!(!place(t.path(), &c, "client", false, 2026, 12).unwrap().dated);
        assert_eq!(exports_place(t.path(), &c.layout, false, 2026, 12).unwrap(), t.path().join("MR KOBAYASHY 2026/PHOTO RETOUCHE /decembre"));
    }

    #[test]
    fn a_new_or_studio_disk_keeps_the_studio_layout() {
        let t = tmp("neuf");
        let c = drives::register(t.path(), "NEUF", "baladeur").unwrap();
        assert_eq!(at(t.path(), &c, "client", false, 2026, 12), "");
        for n in ["Awa - 12 décembre", "Binta - 13 décembre", "Carine - 14 décembre"] {
            fs::create_dir_all(t.path().join("PHOTOS/CLIENTS/2026/Décembre").join(n)).unwrap();
        }
        for n in ["Darling", "Delice"] {
            fs::create_dir_all(t.path().join("ANCIEN/CLIENT").join(n)).unwrap();
        }
        assert_eq!(at(t.path(), &c, "client", false, 2026, 12), "");
        assert!(exports_place(t.path(), &c.layout, false, 2026, 12).is_none());
    }

    #[test]
    fn learns_what_was_shown() {
        let t = tmp("montre");
        drives::register(t.path(), "D", "baladeur").unwrap();
        learn(t.path(), "client", false, "Mes séances/2026/12 - DECEMBRE", (2026, 12), false);
        let c = drives::read_config(t.path()).unwrap();
        assert_eq!(at(t.path(), &c, "client", false, 2026, 12), "Mes séances/2026/12 - DECEMBRE");
        assert_eq!(at(t.path(), &c, "client", false, 2027, 2), "Mes séances/2027/02 - FEVRIER");
        assert_eq!(at(t.path(), &c, "perso", false, 2026, 12), "");
        learn(t.path(), "client", false, "", (2026, 12), false);
        assert_eq!(at(t.path(), &drives::read_config(t.path()).unwrap(), "client", false, 2026, 12), "");
    }

    #[test]
    fn month_names_look_like_their_neighbours() {
        let v = |x: &[&str]| x.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(month_like(12, 2026, &v(&["aout", "SEPTEMBRE", "octobre"])), "decembre");
        assert_eq!(month_like(8, 2026, &v(&["Décembre", "Novembre"])), "Août");
        assert_eq!(month_like(1, 2027, &v(&["11 - Novembre", "12 - Décembre"])), "01 - Janvier");
        assert_eq!(month_like(1, 2027, &v(&["Novembre 2026", "Décembre 2026"])), "Janvier 2027");
    }
}

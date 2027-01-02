//! Rangement par nom : CLIENTS|MODELES|MARIAGES|EVENEMENTS / Awa / PHOTOS / Shooting 1 /
//! {RAW, SELECTION, TIF, JPEG} et … / VIDEOS / Tournage 1 / {RUSHES, MONTAGE, EXPORTS}.
//! Un dossier où tout a été copié pêle-mêle est trié fichier par fichier : les photos d'un côté, les
//! vidéos de l'autre, les réglages avec leur photo, les moments d'un mariage (DOT, MAIRIE) gardés.
//! Ce qui est marqué « pas concerné » et les grands dossiers de retouches ne bougent pas.

use super::*;
use crate::{clients, shoots};

pub(super) fn on(l: &drives::Layout) -> bool {
    l.tree() == drives::Tree::Nom
}

/// Nom exact du dossier sur le disque (« LAPKA  » garde son espace).
fn raw_name(d: &Path) -> String {
    d.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn comps(rel: &str) -> Vec<&str> {
    rel.split('/').filter(|c| !c.is_empty()).collect()
}

fn fold_name(s: &str) -> String {
    shoots::fold(&fold(s.trim()))
}

/// Place d'un dossier dans CLIENTS, MODELES… Un shooting a l'année 0 : son dossier n'en dit rien.
pub(super) fn pos(l: &drives::Layout, rel: &str) -> Option<Pos> {
    let c = comps(rel);
    if !on(l) || c.is_empty() || !cat_folders(l).iter().any(|(_, f)| same(f, c[0])) {
        return None;
    }
    Some(match (c.len(), l.named_shoot(c.iter().copied())) {
        (1, _) => Pos::Tree,
        (4, Some((key, _))) => Pos::Project(key, 0, 1, 1),
        _ => Pos::Outside,
    })
}

/// CLIENTS/Awa/PHOTOS/Shooting 1 : un shooting à sa place.
fn is_shoot(l: &drives::Layout, rel: &str) -> bool {
    matches!(pos(l, rel), Some(Pos::Project(..)))
}

/// Côté vidéos de la personne (CLIENTS/Awa/VIDEOS/…).
pub(super) fn video_side(l: &drives::Layout, rel: &str) -> bool {
    let c = comps(rel);
    on(l) && c.len() > 2 && pos(l, c[0]).is_some() && same(c[2], &l.videos)
}

/// Un projet du rangement d'avant (PHOTOS/CLIENTS/2026/Décembre/…) : à ranger par nom.
pub(super) fn old_place(l: &drives::Layout, rel: &str) -> bool {
    on(l) && !is_shoot(l, rel) && matches!(tree_pos(l, rel), Pos::Project(k, ..) if k != RETOUCHE)
}

/// Grand dossier de retouches (PHOTOS RETOUCHEES, LIVRAISON CLIENTS) : il reste où il est.
pub(super) fn retouched(u: &Unit) -> bool {
    u.raw * 2 < u.raw + u.image + u.video && under_retouch(&u.rel)
}

/// Le nom du dossier de la personne, du couple ou de l'événement. Vide : personne n'est nommé.
fn who(l: &drives::Layout, u: &Unit) -> String {
    let c = comps(&u.rel);
    // Déjà sous CLIENTS/Awa : c'est Awa, quel que soit le nom du sous-dossier.
    if u.source != "manuel" && u.before.is_none() && c.len() > 1 && pos(l, c[0]).is_some() && !(u.kind == "vrac" && c.len() < 2) && is_name(c[1]) {
        return drives::person_name(&u.category, c[1]);
    }
    let mut n = drives::person_name(&u.category, &u.name);
    if u.source == "manuel" || n.starts_with("Séance du ") {
        return n;
    }
    // « Shooting Awa », « Portraits de Binta » -> « Awa », « Binta ».
    let ws: Vec<&str> = n.split_whitespace().collect();
    let skip = ws.iter().take_while(|w| ["shooting", "shoot", "seance", "portrait", "portraits", "photos", "de", "d", "avec", "-"].contains(&fold_name(w).as_str())).count();
    if skip > 0 && ws.get(skip).is_some_and(|w| w.chars().next().is_some_and(char::is_uppercase)) {
        n = ws[skip..].join(" ");
    }
    // « stella et marc » -> « Stella et Marc ».
    if !n.chars().any(char::is_uppercase) {
        n = n.split(' ').map(|w| {
            let mut it = w.chars();
            match it.next() {
                Some(a) if !["et", "de", "du", "des", "la", "le"].contains(&w) => a.to_uppercase().chain(it).collect(),
                _ => w.to_string(),
            }
        }).collect::<Vec<String>>().join(" ");
    }
    n
}

/// Sait-on de qui il s'agit ?
pub(super) fn named(l: &drives::Layout, u: &Unit) -> bool {
    let n = who(l, u);
    !n.is_empty() && !n.starts_with("Séance du ")
}

/// Bloc déjà à une place de l'arborescence, nouvelle ou ancienne.
pub(super) fn rule_range(root: &Path, l: &drives::Layout, u: &mut Unit) {
    let sheet = projects::load(&abs(root, &u.rel)).unwrap_or_default();
    let sheet_date = Some(sheet.shoot_date.clone()).filter(|d| parse_date(d).is_some());
    u.source = "regle".into();
    u.confidence = 100;
    if let Some(Pos::Project(cat, ..)) = pos(l, &u.rel) {
        u.category = cat;
        u.name = comps(&u.rel)[1].to_string();
        u.date = sheet_date.unwrap_or_else(|| u.day.clone());
        // Tout le reste du shooting est à sa place ; des vidéos copiées avec les photos, non.
        let mixed = u.video > 0 && u.raw + u.image > 0 && !video_side(l, &u.rel) && !is_session(&abs(root, &u.rel));
        u.fixed = !mixed;
        u.checked = mixed;
        u.reason = if mixed { "Déjà rangé, mais des vidéos sont mélangées aux photos : elles iront dans VIDEOS, chez la même personne." } else { "Déjà rangé au nom de la personne : je n'y touche pas." }.into();
        return;
    }
    let Pos::Project(cat, y, m, d) = tree_pos(l, &u.rel) else { return };
    let own = last_comp(&u.rel).to_string();
    let placed = if m == 0 { format!("{y:04}-01-01") } else { format!("{y:04}-{m:02}-{d:02}") };
    u.date = if m > 0 && shoots::project_date(&own).is_some() {
        placed
    } else {
        sheet_date.or_else(|| Some(u.day.clone()).filter(|d| d.get(..4) == placed.get(..4))).unwrap_or(placed)
    };
    u.category = if cat == RETOUCHE { cat.clone() } else { cat };
    u.name = clean_name(if drives::person_name(&u.category, &sheet.name).is_empty() { &own } else { &sheet.name });
    if u.category == RETOUCHE {
        u.fixed = true;
        u.checked = false;
        u.reason = "Photos retouchées : je n'y touche pas.".into();
        return;
    }
    if !named(l, u) {
        u.name = fallback_name(u);
        u.confidence = 50;
    }
    u.fixed = u.raw + u.image + u.video == 0;
    u.checked = !u.fixed;
    u.reason = "Ancien rangement (par mois ou par année) : il ira au nom de la personne.".into();
    hold(l, u);
}

// ---------- destinations ----------

/// CLIENTS/Awa/PHOTOS/Shooting et CLIENTS/Awa/VIDEOS/Tournage ; le numéro est donné par `plan`.
pub(super) fn dests(l: &drives::Layout, u: &Unit) -> (String, String) {
    if is_shoot(l, &u.rel) && !u.moved && u.source == "regle" {
        return (u.rel.clone(), if u.video > 0 && !video_side(l, &u.rel) { side(l, u, true) } else { String::new() });
    }
    if u.moved {
        let video = in_videos(l, &u.rel) || (inside(&u.rel, TRIAGE) && u.media == "video");
        return (side(l, u, video), if u.rel_video.is_empty() { String::new() } else { side(l, u, true) });
    }
    let photos = u.raw + u.image > 0 && !(u.kind == "range" && in_videos(l, &u.rel));
    match (photos, u.video > 0) {
        (true, true) if !["session", "catalogue"].contains(&u.kind.as_str()) => (side(l, u, false), side(l, u, true)),
        (false, _) if u.video > 0 || in_videos(l, &u.rel) => (side(l, u, true), String::new()),
        _ => (side(l, u, false), String::new()),
    }
}

fn side(l: &drives::Layout, u: &Unit, video: bool) -> String {
    let Some(cat) = l.category(&u.category) else { return join_rel(TRIAGE, &u.rel) };
    let n = Some(who(l, u)).filter(|n| !n.is_empty()).unwrap_or_else(|| if u.source == "manuel" { u.name.clone() } else { fallback_name(u) });
    // `shoot_parent` retire « Mariage de » et les noms qui ne disent rien : ici, c'est déjà fait.
    let parent = join_rel(&join_rel(&cat.folder, &clean_name(&n)), if video { &l.videos } else { &l.photos });
    join_rel(&parent, drives::shoot_word(video))
}

/// Écriture réelle de chaque dossier déjà là (« clients/awa/Photos ») ; un nom pas encore sur le disque
/// garde l'écriture de sa première place dans le plan.
fn spelled(root: &Path, rel: &str, seen: &mut HashMap<String, Vec<String>>) -> String {
    let mut out = String::new();
    for c in comps(rel) {
        let list = seen.entry(out.clone()).or_insert_with(|| {
            let mut v: Vec<String> = shoots::subdirs(&abs(root, &out)).iter().map(|d| raw_name(d)).collect();
            v.sort();
            v
        });
        let real = match list.iter().find(|n| same(n, c)).or_else(|| list.iter().find(|n| fold_name(n) == fold_name(c))) {
            Some(n) => n.clone(),
            None => {
                list.push(c.to_string());
                c.to_string()
            }
        };
        out = join_rel(&out, &real);
    }
    out
}

/// Numéros des shootings déjà dans ce dossier.
fn last_number(root: &Path, parent: &str) -> u32 {
    shoots::subdirs(&abs(root, parent)).iter().filter_map(|d| drives::shoot_number(&raw_name(d))).max().unwrap_or(0)
}

/// « …/PHOTOS/Shooting 3 - DOT » pris : « Shooting 4 - DOT ».
pub(super) fn next_free(root: &Path, want: &str) -> String {
    let (parent, name) = (parent_rel(want), last_comp(want));
    let Some(n) = drives::shoot_number(name) else { return want.to_string() };
    let word = name.split(' ').next().unwrap_or("Shooting");
    let tail = name[word.len() + 1..].trim_start_matches(|c: char| c.is_ascii_digit());
    join_rel(parent, &format!("{word} {}{tail}", n.max(last_number(root, parent) + 1)))
}

/// Un bloc qui change de place entier : séance Capture One, catalogue, shooting déjà au propre.
fn whole(root: &Path, l: &drives::Layout, u: &Unit) -> bool {
    ["session", "catalogue"].contains(&u.kind.as_str())
        || (["projet", "range"].contains(&u.kind.as_str()) && is_session(&abs(root, &u.rel)))
        || (is_shoot(l, &u.rel) && u.dest_video.is_empty() && u.kind != "vrac")
}

/// Destinations de tout le plan, dans l'ordre des dates : « Shooting 1 » est le plus ancien.
pub(super) fn plan(root: &Path, l: &drives::Layout, st: &mut State, only: Option<&HashSet<u32>>) {
    let frozen = |u: &Unit| u.status == "done" || only.is_some_and(|o| !o.contains(&u.id)) || kept_dest(root, u);
    let mut last: HashMap<String, u32> = HashMap::new();
    let mut used: HashSet<String> = HashSet::new();
    for d in st.units.iter().filter(|u| frozen(u)).flat_map(|u| [&u.dest, &u.dest_video]).filter(|d| !d.is_empty()) {
        used.insert(fold(d));
        if let Some(n) = drives::shoot_number(last_comp(d)) {
            let e = last.entry(fold(parent_rel(d))).or_default();
            *e = n.max(*e);
        }
    }
    let root_len = root.to_string_lossy().chars().count();
    let mut seen = HashMap::new();
    let mut order: Vec<usize> = (0..st.units.len()).filter(|&i| !frozen(&st.units[i])).collect();
    order.sort_by(|&a, &b| {
        let k = |u: &Unit| (if parse_date(&u.date).is_some() { u.date.clone() } else { u.day.clone() }, u.rel.clone());
        k(&st.units[a]).cmp(&k(&st.units[b]))
    });
    for i in order {
        let u = &mut st.units[i];
        u.note.clear();
        if u.media.is_empty() {
            u.media = media_of(u).into();
        }
        // Le plus long : « …/Shooting 12/SELECTION/<chemin dans le dossier> ».
        let over = |d: &str, more: usize| (root_len + 1 + d.chars().count() + more + u.max_rel + 5).saturating_sub(MAX_PATH);
        let (d, v) = base_dests(l, u);
        if u.category == "divers" || u.category == RETOUCHE {
            if u.category == "divers" && !d.is_empty() && over(&d, 1) > 0 {
                (u.dest, u.dest_video) = Default::default();
                u.note = "Reste en place : dans « À TRIER », le chemin serait trop long pour Windows.".into();
                continue;
            }
            let merge = u.category == "divers" && u.kind == "vrac" && !u.moved;
            let mut pick = |want: String, from: &str| {
                let (mut c, mut i) = (want.clone(), 2);
                while !want.is_empty() && !merge && (used.contains(&fold(&c)) || (!same(&c, from) && abs(root, &c).exists())) {
                    c = with_suffix(&want, i);
                    i += 1;
                }
                used.insert(fold(&c));
                c
            };
            let (a, b) = (pick(d, &u.rel), pick(v, if u.moved { &u.rel_video } else { &u.rel }));
            (u.dest, u.dest_video) = (a, b);
            if u.kind != "vrac" && inside(&u.dest, &u.rel) && !same(&u.dest, &u.rel) {
                (u.dest, u.dest_video) = Default::default();
            }
            continue;
        }
        let o = over(&d, 14);
        let (d, v) = if !d.is_empty() && o > 0 {
            let short = clean_name(&u.name.chars().take(u.name.chars().count().saturating_sub(o).max(16)).collect::<String>());
            if short != u.name {
                u.name = short;
                u.note = "Nom raccourci : le chemin serait trop long pour Windows.".into();
            }
            base_dests(l, u)
        } else {
            (d, v)
        };
        // Un moment d'un mariage rangé à part : « Shooting 2 - DOT ».
        let own = own_dir(u);
        let moment = if u.kind != "vrac" && !u.moved && ceremony(&own) { format!(" - {own}") } else { String::new() };
        let mut place = |want: String, from: &str| -> String {
            if want.is_empty() || same(&want, from) {
                return want;
            }
            let want = spelled(root, &want, &mut seen);
            let parent = parent_rel(&want).to_string();
            // Même personne, même côté : il a déjà son numéro.
            if is_shoot(l, from) && same(parent_rel(from), &parent) {
                return from.to_string();
            }
            let e = last.entry(fold(&parent)).or_default();
            *e = (*e).max(last_number(root, &parent)) + 1;
            format!("{want} {e}{moment}")
        };
        let (rel, rel_video) = (u.rel.clone(), if u.moved { u.rel_video.clone() } else { String::new() });
        u.dest = place(d, &rel);
        u.dest_video = place(v, &rel_video);
        if whole(root, l, u) && !u.moved {
            u.dest_video.clear();
            if inside(&u.dest, &u.rel) && !same(&u.dest, &u.rel) {
                u.dest.clear();
                u.note = "Une séance Capture One ou un catalogue reste entier : il est déjà au bon nom.".into();
            }
        }
    }
}

// ---------- rangement ----------

#[derive(Clone, Copy, PartialEq)]
enum Role {
    Plain,
    Selection,
    Done,
}

/// Noms des dossiers d'un shooting, tels que le disque les a choisis.
struct Names {
    raw: String,
    selection: String,
    rushes: String,
    montage: String,
    exports: String,
}

struct Env<'a> {
    u: &'a Unit,
    src: &'a str,
    photo: Option<String>,
    video: Option<String>,
    names: Names,
    /// Photos et vidéos finies d'après leur nom (« DSC_1-retouche.jpg »), par chemin dans le bloc.
    finished: HashSet<String>,
    /// Seulement ces fichiers (photos en vrac).
    files: Option<HashSet<String>>,
    /// Shooting déjà au propre : seules ses vidéos partent.
    only_video: bool,
}

const MONTAGE_PKG: &[&str] = &["fcpbundle", "imovielibrary", "dvr"];

fn one_word(name: &str, list: &[&str]) -> bool {
    let w = role_words(name);
    w.len() == 1 && list.contains(&w[0].as_str())
}

/// Photo finie en fichier natif : avec les TIF.
fn native(name: &str) -> bool {
    ["tif", "tiff", "psd", "psb"].contains(&ext_of(name).as_str())
}

impl Env<'_> {
    fn is_dest(&self, rel: &str) -> bool {
        [&self.photo, &self.video].into_iter().flatten().any(|d| same(d, rel))
    }

    /// Dossier qui reçoit ce qui n'est ni une photo ni une vidéo.
    fn home(&self, kept: &str) -> String {
        join_rel(self.photo.as_ref().or(self.video.as_ref()).map_or("", String::as_str), kept)
    }

    fn montage(&self, kept: &str) -> String {
        match &self.video {
            Some(v) => join_rel(&join_rel(v, &self.names.montage), kept),
            None => self.home(kept),
        }
    }
}

/// Range un dossier du bloc : ses sous-dossiers d'abord, puis ses fichiers. `kp`, `kv` : ce qu'on garde du
/// chemin, côté photos et côté vidéos (« DOT »).
fn visit(cx: &mut Ctx, e: &Env, inner: &str, kp: &str, kv: &str, role: Role) -> Result<(), String> {
    let rel = join_rel(e.src, inner);
    let dir = abs(cx.root, &rel);
    let (mut names, mut dirs) = (Vec::new(), Vec::new());
    for x in fs::read_dir(&dir).map_err(|x| format!("« {rel} » illisible : {x}"))?.flatten() {
        let name = x.file_name().to_string_lossy().into_owned();
        match x.file_type() {
            Ok(t) if t.is_dir() => dirs.push(name),
            Ok(t) if t.is_file() && !junk(&name) && name != projects::FILE => names.push(name),
            _ => {}
        }
    }
    names.sort();
    dirs.sort();
    let c1 = last_comp(&rel).eq_ignore_ascii_case("CaptureOne");
    for d in dirs.iter().filter(|_| e.files.is_none()) {
        let sub = join_rel(inner, d);
        let from = join_rel(&rel, d);
        let path = dir.join(d);
        if e.is_dest(&from) || drives::off_limits_name(d) {
            continue;
        }
        let finished = export_place(d, false)
            .filter(|_| !(clients::vague_exports(d) && clients::rushes_dir(&path)))
            .or_else(|| (clients::is_client_dir(d) && !has_raw(&path) && !finished_in(&path).is_empty()).then(|| clean_name(d)));
        if d.eq_ignore_ascii_case("CaptureOne") {
            // Ses réglages suivent leurs photos ; seuls ses dossiers d'export sont lus.
            visit_exports(cx, e, &sub, kp, kv)?;
            continue;
        }
        if c1 && finished.is_none() {
            continue;
        }
        if skip_dir(d) {
            if !e.only_video && !drives::holds_off_limits(&path) {
                move_free(cx, e.u.id, &from, &e.home(&join_rel(kp, d)), 0)?;
            }
            continue;
        }
        let pack = MONTAGE_PKG.contains(&ext_of(d).as_str());
        let montage = e.video.is_some() && (pack || clients::montage_dir(d));
        let block = e.video.is_some() && VIDEO_BLOCKS.iter().any(|b| b.eq_ignore_ascii_case(d)) && has_video(&path);
        if montage || block || closed_dir(&path, d) {
            if drives::holds_off_limits(&path) || (e.only_video && !montage && !block) {
                continue;
            }
            if montage && !pack {
                visit_exports(cx, e, &sub, kp, kv)?;
            }
            let to = if block {
                join_rel(&join_rel(e.video.as_deref().unwrap_or(""), &e.names.rushes), &join_rel(kv, d))
            } else if montage && !pack && clients::is_montage(d) {
                e.montage(kv)
            } else if montage {
                e.montage(&join_rel(kv, d))
            } else {
                e.home(&join_rel(kp, d))
            };
            if cx.already(&from).is_none() {
                move_free(cx, e.u.id, &from, &to, 0)?;
            }
            continue;
        }
        let keep = |k: &str| join_rel(k, &clean_name(d));
        let (p, v, r) = match (finished, sub_role(d, false)) {
            (Some(place), _) => (join_rel(kp, &place), kv.to_string(), Role::Done),
            (None, SubRole::Selection) => (if shoots::is_named_selection(d) { keep(kp) } else { kp.to_string() }, keep(kv), Role::Selection),
            (None, SubRole::Old) => (keep(kp), keep(kv), Role::Selection),
            _ if inner_role(d, false) == SubRole::Raw || one_word(d, &["video", "videos", "rush", "rushs", "clip", "clips", "film", "films", "jpeg", "jpg", "jpegs", "jpgs", "tif", "tiff", "private"]) => {
                (kp.to_string(), kv.to_string(), role)
            }
            _ => (keep(kp), keep(kv), role),
        };
        visit(cx, e, &sub, &p, &v, r)?;
    }
    if c1 {
        return Ok(());
    }

    // Un essai interrompu en a déjà déplacé : ils comptent encore, et leur photo garde la même place.
    let mut before: HashMap<String, String> = HashMap::new();
    for (from, to) in &cx.prev {
        if parent_rel(from) == rel && from != &rel && !dir.join(last_comp(from)).exists() && is_media(kind_code(last_comp(from))) && abs(cx.root, to).exists() {
            before.insert(last_comp(from).to_string(), parent_rel(to).to_string());
        }
    }
    names.extend(before.keys().cloned());
    if let Some(only) = &e.files {
        names.retain(|n| only.contains(n));
    }
    names.sort();
    names.dedup();
    let stem = |n: &str| split_ext(n).0.to_lowercase();
    let known: HashMap<String, String> = before.iter().map(|(n, to)| (n.to_lowercase(), to.clone())).collect();
    let raws: HashMap<String, String> = names.iter().filter(|n| kind_code(n) == K_RAW).map(|n| (stem(n), n.clone())).collect();
    let pairs = role == Role::Done && !raws.is_empty() && clients::keeps_pairs(&dir);
    let videos: Vec<String> = names.iter().filter(|n| kind_code(n) == K_VID).map(|n| stem(n)).collect();
    let bucket = |n: &str| -> Option<String> {
        if let Some(t) = known.get(&n.to_lowercase()) {
            return Some(t.clone());
        }
        let k = kind_code(n);
        let done = role == Role::Done || e.finished.contains(&join_rel(inner, n));
        if k == K_VID {
            return Some(match &e.video {
                Some(v) => join_rel(&join_rel(v, if done { &e.names.exports } else { &e.names.rushes }), kv),
                None => e.home(kv),
            });
        }
        // « C0001M01.XML », « C0001.THM » : avec leur vidéo.
        if !is_media(k) && k != K_XMP && e.video.is_some() {
            let low = n.to_lowercase();
            if let Some(v) = videos.iter().filter(|s| low.starts_with(s.as_str())).max_by_key(|s| s.len()) {
                let done = role == Role::Done || names.iter().any(|x| kind_code(x) == K_VID && stem(x) == *v && e.finished.contains(&join_rel(inner, x)));
                return Some(join_rel(&join_rel(e.video.as_deref().unwrap_or(""), if done { &e.names.exports } else { &e.names.rushes }), kv));
            }
        }
        if e.only_video {
            return None;
        }
        let Some(photo) = &e.photo else {
            return Some(if clients::montage_file(n) || is_media(k) { e.montage(kv) } else { e.home(kv) });
        };
        let at = |b: &str| Some(join_rel(&join_rel(photo, b), kp));
        let finished = if native(n) { drives::TIF } else { drives::JPEG };
        match k {
            K_RAW => at(if role == Role::Selection { &e.names.selection } else { &e.names.raw }),
            // « Sélection finale » : le JPEG de l'appareil reste avec son RAW.
            K_IMG if pairs && raws.get(&stem(n)).is_some_and(|r| clients::same_shot(&dir.join(n), &dir.join(r))) => at(&e.names.raw),
            // « titre.psd » au milieu des rushes sert au montage.
            K_IMG if native(n) && ext_of(n).starts_with("ps") && raws.is_empty() && !videos.is_empty() && !done => Some(e.montage(kv)),
            K_IMG if done => at(finished),
            K_IMG if role == Role::Selection => at(&e.names.selection),
            K_IMG if !raws.is_empty() => at(&e.names.raw),
            K_IMG => at(finished),
            // Réglages d'une photo : avec elle (voir `move_group`). Seuls, avec les RAW du dossier.
            K_XMP if names.iter().any(|x| is_media(kind_code(x)) && (stem(x) == stem(n) || prefixed(n, x))) => None,
            K_XMP if !raws.is_empty() => at(&e.names.raw),
            _ if names.iter().any(|x| is_media(kind_code(x)) && (prefixed(n, x) || (stem(x) == stem(n) && SIDECAR_EXT.contains(&split_ext(n).1.to_lowercase().as_str())))) => None,
            _ if clients::montage_file(n) && e.video.is_some() => Some(e.montage(kv)),
            _ => Some(e.home(kp)),
        }
    };
    let mut groups: std::collections::BTreeMap<String, Vec<String>> = Default::default();
    for n in &names {
        if let Some(to) = bucket(n) {
            groups.entry(to).or_default().push(n.clone());
        }
    }
    // Le plus gros en dernier : s'il ne reste que lui, le dossier est renommé d'un coup. Mais une photo et
    // sa retouche portent le même nom : les réglages (XMP) vont d'abord avec le RAW.
    let raw_to = names.iter().find(|n| kind_code(n) == K_RAW).and_then(|n| bucket(n));
    let shared = groups.iter().any(|(to, l)| Some(to) != raw_to.as_ref() && l.iter().any(|n| raws.contains_key(&stem(n))));
    let mut groups: Vec<(String, Vec<String>)> = groups.into_iter().collect();
    groups.sort_by_key(|(to, l)| (Some(to) != raw_to.as_ref() || !shared, l.len()));
    let count = groups.len();
    let main = raw_to.or_else(|| groups.last().map(|g| g.0.clone()));
    for (i, (to, list)) in groups.into_iter().enumerate() {
        let alone = i + 1 == count && e.files.is_none() && !e.only_video && !e.is_dest(&to) && !inside(&to, &rel) && fs::symlink_metadata(abs(cx.root, &to)).is_err();
        if alone && lone(cx, e, &rel)? {
            cx.mv(e.u.id, &rel, &to)?;
            cx.files += list.len();
            return Ok(());
        }
        cx.move_group(e.u.id, &rel, &list, &to)?;
    }
    // Ce qui reste des réglages Capture One (aperçus, réglages sans photo) suit les RAW.
    let left = join_rel(&rel, "CaptureOne");
    if e.files.is_none() && !e.only_video && abs(cx.root, &left).is_dir() && !drives::holds_off_limits(&abs(cx.root, &left)) {
        if let Some(to) = main {
            move_free(cx, e.u.id, &left, &join_rel(&to, "CaptureOne"), 0)?;
        }
    }
    Ok(())
}

/// Dossiers d'exports dans un dossier qui part entier (« CaptureOne/Output », « MONTAGE/Exports »).
fn visit_exports(cx: &mut Ctx, e: &Env, inner: &str, kp: &str, kv: &str) -> Result<(), String> {
    for p in shoots::subdirs(&abs(cx.root, &join_rel(e.src, inner))) {
        let name = raw_name(&p);
        if let Some(place) = export_place(&name, false).filter(|_| !drives::off_limits_name(&name) && !(clients::vague_exports(&name) && clients::rushes_dir(&p))) {
            visit(cx, e, &join_rel(inner, &name), &join_rel(kp, &place), kv, Role::Done)?;
        }
    }
    Ok(())
}

/// Le dossier n'a plus que ses fichiers (et ses réglages Capture One) : ses sous-dossiers vidés sont retirés.
fn lone(cx: &mut Ctx, e: &Env, rel: &str) -> Result<bool, String> {
    let subs: Vec<String> = shoots::subdirs(&abs(cx.root, rel)).iter().map(|d| raw_name(d)).filter(|n| !n.eq_ignore_ascii_case("CaptureOne")).collect();
    let empty = |n: &String| !skip_dir(n) && !has_files(&abs(cx.root, &join_rel(rel, n))) && !drives::holds_off_limits(&abs(cx.root, &join_rel(rel, n)));
    // (`subdirs` ne montre pas les dossiers cachés.)
    let hidden = fs::read_dir(abs(cx.root, rel)).into_iter().flatten().flatten().any(|x| x.path().is_dir() && skip_dir(&x.file_name().to_string_lossy()));
    if hidden || rel.is_empty() || e.is_dest(rel) || !subs.iter().all(empty) || drives::holds_off_limits(&abs(cx.root, rel)) || abs(cx.root, rel).join(projects::FILE).exists() {
        return Ok(false);
    }
    for n in subs {
        cx.drop_empty(e.u.id, &join_rel(rel, &n))?;
    }
    Ok(true)
}

/// Retire ce que le rangement a vidé. Un dossier où il reste quelque chose (« pas concerné »…) est gardé.
fn sweep(cx: &mut Ctx, e: &Env, rel: &str) -> Result<(), String> {
    let p = abs(cx.root, rel);
    if !p.is_dir() || e.is_dest(rel) {
        return Ok(());
    }
    if !has_files(&p) {
        return cx.drop_empty(e.u.id, rel);
    }
    for d in shoots::subdirs(&p) {
        let n = raw_name(&d);
        if !skip_dir(&n) {
            sweep(cx, e, &join_rel(rel, &n))?;
        }
    }
    Ok(())
}

/// Ce bloc est-il rangé ici, fichier par fichier ? (Sinon il change de place entier.)
pub(super) fn sorts(root: &Path, l: &drives::Layout, u: &Unit) -> bool {
    on(l) && !["divers", RETOUCHE].contains(&u.category.as_str()) && !whole(root, l, u)
}

/// Range un bloc dans le dossier de la personne. Peut reprendre après une coupure.
pub(super) fn sort(cx: &mut Ctx, l: &drives::Layout, u: &Unit, prev: &HashMap<(u32, String), String>) -> Result<(Vec<(String, String)>, usize), String> {
    let in_place = u.kind == "range" && same(&u.dest, &u.rel);
    let src = abs(cx.root, &u.rel);
    let key = dest_key(u, "photo");
    if !src.is_dir() && !prev.contains_key(&(u.id, key.clone())) {
        return Err(format!("« {} » est introuvable (déplacé ou supprimé depuis l'analyse ?)", u.rel));
    }
    let first = if in_place { u.rel.clone() } else { cx.resolve(u.id, &key, &u.dest, prev)? };
    let second = if u.dest_video.is_empty() { None } else { Some(cx.resolve(u.id, &dest_key(u, "video"), &u.dest_video, prev)?) };
    let (photo, video) = if second.is_none() && video_side(l, &first) { (None, Some(first)) } else { (Some(first), second) };
    if src.is_dir() {
        let montage = l.video_subdirs.iter().find(|s| clients::is_montage(s)).cloned().unwrap_or_else(|| "MONTAGE".into());
        let e = Env {
            u,
            src: &u.rel,
            names: Names {
                raw: l.media_subdir(false).unwrap_or("RAW").into(),
                selection: work_target(l, false, SubRole::Selection).unwrap_or_else(|| "SELECTION".into()),
                rushes: l.media_subdir(true).unwrap_or("RUSHES").into(),
                montage,
                exports: l.finished_dir(true).into(),
            },
            finished: if u.kind == "vrac" {
                clients::finished_files(&src)
            } else {
                clients::loose_finished(&src).into_iter().flat_map(|(inner, _, files)| files.into_iter().map(move |f| join_rel(&inner, &f))).collect()
            },
            files: (u.kind == "vrac").then(|| u.files.iter().cloned().collect()),
            only_video: in_place,
            photo: photo.clone(),
            video: video.clone(),
        };
        let sheet = join_rel(&u.rel, projects::FILE);
        if !in_place && u.kind != "vrac" && abs(cx.root, &sheet).is_file() {
            correct_project(cx, u, &u.rel)?;
            let to = join_rel(&e.home(""), projects::FILE);
            cx.mv(u.id, &sheet, &to)?;
        }
        let moved = visit(cx, &e, "", "", "", Role::Plain);
        if moved.is_ok() && !in_place && u.kind != "vrac" {
            // (Le dossier lui-même a pu devenir « RAW » d'un coup.)
            sweep(cx, &e, &u.rel)?;
        }
        // Même si un fichier a échoué (ouvert ailleurs…), ce qui est arrivé devient un projet suivi.
        let n = sheets(cx, l, u, &photo, &video)?;
        return moved.map(|_| (Vec::new(), n));
    }
    sheets(cx, l, u, &photo, &video).map(|n| (Vec::new(), n))
}

/// Fiche et dossiers de travail de chaque côté où quelque chose est arrivé.
fn sheets(cx: &mut Ctx, l: &drives::Layout, u: &Unit, photo: &Option<String>, video: &Option<String>) -> Result<usize, String> {
    let mut n = 0;
    for (dest, other, v) in [(photo, video, false), (video, photo, true)] {
        let Some(d) = dest.as_ref().filter(|d| has_files(&abs(cx.root, d)) && abs(cx.root, d).is_dir()) else { continue };
        n += register_project(cx, l, u, d, if v { "video" } else { "photo" }, other.as_deref())? as usize;
        for s in work_dirs(l, v) {
            cx.mkdirs(u.id, &join_rel(d, &s))?;
        }
    }
    Ok(n)
}

fn work_dirs(l: &drives::Layout, video: bool) -> Vec<String> {
    l.subdirs(video).to_vec()
}

/// L'autre côté du même shooting : même personne, même jour (CLIENTS/Awa/VIDEOS/Tournage 1).
pub(super) fn twin(root: &Path, l: &drives::Layout, rel: &str, date: &str) -> Option<String> {
    let c = comps(rel);
    if !is_shoot(l, rel) {
        return None;
    }
    let other = join_rel(&format!("{}/{}", c[0], c[1]), if video_side(l, rel) { &l.photos } else { &l.videos });
    shoots::subdirs(&abs(root, &other)).iter().find(|d| projects::load(d).is_some_and(|p| p.shoot_date == date)).map(|d| join_rel(&other, &raw_name(d)))
}

#[cfg(test)]
mod tests {
    use super::super::tests::{again, apply_ok, by_origin, his_drive, put, stable_then_back, tmp, tree, CRASH};
    use super::*;

    fn start(tag: &str, files: &[(&str, &str)]) -> (PathBuf, PathBuf, Vec<String>) {
        let (root, store) = tmp(tag);
        drives::tests::register_named(&root, "baladeur");
        for (rel, date) in files {
            put(&root, rel, date);
        }
        let before = tree(&root);
        again(&store, &root);
        (root, store, before)
    }

    /// Fichiers du disque (sans les fiches), dans l'ordre.
    fn files(root: &Path, under: &str) -> Vec<String> {
        tree(root).iter().filter(|t| !t.ends_with('/') && t.starts_with(under) && !t.contains(projects::FILE)).map(|t| t.split(" = ").next().unwrap()[under.len()..].to_string()).collect()
    }

    /// Le mariage que le photographe a copié pêle-mêle : photos et vidéos dans le même dossier.
    const WEDDING: &[(&str, &str)] = &[
        ("WEDDING/DECEMBRE/STELLA ET MARC/photo/DSC_1.NEF", "2026-12-12"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/photo/DSC_1.JPG", "2026-12-12"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/photo/DSC_1.xmp", "2026-12-13"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/photo/DSC_2.NEF", "2026-12-12"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/photo/CaptureOne/Settings153/DSC_1.NEF.cos", "2026-12-13"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/photo/CaptureOne/Cache/Thumbnails/DSC_1.NEF.cot", "2026-12-13"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/photo/DOT/DSC_10.NEF", "2026-11-28"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/photo/DOT/DSC_10.xmp", "2026-11-28"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/photo/MAIRIE/100NIKON/DSC_20.NEF", "2026-12-12"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/photo/Retouches/DSC_1.jpg", "2027-01-20"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/photo/Retouches/DSC_1.tif", "2027-01-20"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/photo/SELECTION/DSC_2.NEF", "2026-12-12"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/video/C0001.MP4", "2026-12-12"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/video/C0001M01.XML", "2026-12-12"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/video/DOT/C0002.MP4", "2026-11-28"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/video/Export/film.mp4", "2027-01-20"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/video/MONTAGE/mariage.prproj", "2027-01-10"),
        // Posés n'importe où, photos et vidéos ensemble.
        ("WEDDING/DECEMBRE/STELLA ET MARC/DSC_30.NEF", "2026-12-12"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/C0003.MP4", "2026-12-12"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/DSC_31-retouche.jpg", "2027-01-20"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/contrat.pdf", "2026-12-01"),
        ("WEDDING/DECEMBRE/STELLA ET MARC/Album pas concerné/DSC_9.jpg", "2026-12-12"),
        // Ses grands dossiers de retouches : jamais touchés, marqués ou non.
        ("PHOTO RETOUCHE /decembre/stella/DSC_1.jpg", "2026-12-20"),
        ("PHOTOS RETOUCHEES - PAS CONCERNÉ/2026/Décembre/Awa - 12 décembre/DSC_1.jpg", "2026-12-20"),
    ];

    #[test]
    fn a_wedding_copied_in_one_heap_is_split_between_photos_and_videos() {
        let (root, store, before) = start("mariage-pele-mele", WEDDING);
        let st = load_state(&store, &root).unwrap();
        let u = by_origin(&st, "WEDDING");
        assert_eq!((u.category.as_str(), u.rel.as_str(), u.checked, u.held), ("mariage", "WEDDING/DECEMBRE/STELLA ET MARC", true, false), "un seul mariage, proposé");
        assert_eq!((u.dest.as_str(), u.dest_video.as_str()), ("MARIAGES/STELLA ET MARC/PHOTOS/Shooting 1", "MARIAGES/STELLA ET MARC/VIDEOS/Tournage 1"));
        assert!(st.units.iter().filter(|u| u.rel.starts_with("PHOTO")).all(|u| u.fixed && !u.checked), "retouches laissées");
        assert_eq!(tree(&root), before, "rien ne bouge avant l'accord");

        apply_ok(&store, &root);
        assert_eq!(files(&root, "MARIAGES/STELLA ET MARC/"), [
            "PHOTOS/Shooting 1/JPEG/DSC_1.jpg",
            "PHOTOS/Shooting 1/JPEG/DSC_31-retouche.jpg",
            "PHOTOS/Shooting 1/RAW/CaptureOne/Cache/Thumbnails/DSC_1.NEF.cot",
            "PHOTOS/Shooting 1/RAW/CaptureOne/Settings153/DSC_1.NEF.cos",
            "PHOTOS/Shooting 1/RAW/DOT/DSC_10.NEF",
            "PHOTOS/Shooting 1/RAW/DOT/DSC_10.xmp",
            "PHOTOS/Shooting 1/RAW/DSC_1.JPG",
            "PHOTOS/Shooting 1/RAW/DSC_1.NEF",
            "PHOTOS/Shooting 1/RAW/DSC_1.xmp",
            "PHOTOS/Shooting 1/RAW/DSC_2.NEF",
            "PHOTOS/Shooting 1/RAW/DSC_30.NEF",
            "PHOTOS/Shooting 1/RAW/MAIRIE/DSC_20.NEF",
            "PHOTOS/Shooting 1/SELECTION/DSC_2.NEF",
            "PHOTOS/Shooting 1/TIF/DSC_1.tif",
            "PHOTOS/Shooting 1/contrat.pdf",
            "VIDEOS/Tournage 1/EXPORTS/film.mp4",
            "VIDEOS/Tournage 1/MONTAGE/mariage.prproj",
            "VIDEOS/Tournage 1/RUSHES/C0001.MP4",
            "VIDEOS/Tournage 1/RUSHES/C0001M01.XML",
            "VIDEOS/Tournage 1/RUSHES/C0003.MP4",
            "VIDEOS/Tournage 1/RUSHES/DOT/C0002.MP4",
        ]);
        // « Pas concerné » : encore à sa place, et lui seul.
        assert_eq!(files(&root, "WEDDING/"), ["DECEMBRE/STELLA ET MARC/Album pas concerné/DSC_9.jpg"]);
        assert_eq!(files(&root, "PHOTO"), [" RETOUCHE /decembre/stella/DSC_1.jpg", "S RETOUCHEES - PAS CONCERNÉ/2026/Décembre/Awa - 12 décembre/DSC_1.jpg"]);
        let side = |p: &str| projects::load(&abs(&root, p)).unwrap();
        let (p, v) = (side("MARIAGES/STELLA ET MARC/PHOTOS/Shooting 1"), side("MARIAGES/STELLA ET MARC/VIDEOS/Tournage 1"));
        assert_eq!((&p.id, p.media.as_str(), v.media.as_str(), p.shoot_date.as_str()), (&v.id, "photo", "video", "2026-12-12"), "un seul mariage, deux côtés");
        stable_then_back(&store, &root, &before);
    }

    #[test]
    fn months_and_years_become_names() {
        let (root, store, before) = start("mois-vers-noms", &[
            ("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/DSC_1.NEF", "2026-12-12"),
            ("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/DSC_1.JPG", "2026-12-12"),
            ("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/02_SELECTION/DSC_1.NEF", "2026-12-12"),
            ("PHOTOS/CLIENTS/2026/Novembre/awa - 03 novembre/DSC_7.NEF", "2026-11-03"),
            ("VIDEOS/CLIENTS/2026/Décembre/Awa - 12 décembre/C0001.MP4", "2026-12-12"),
            ("PHOTOS/PERSO/Lyne/2026/Lyne - 05 mai/DSC_2.NEF", "2026-05-05"),
            ("PHOTOS/MARIAGES/2026/Binta/DOT/DSC_3.NEF", "2026-06-06"),
            ("CLIENT/aout/dalia/DSC_4.NEF", "2026-08-08"),
            ("CLIENT/aout/dalia/Retouches/DSC_4.jpg", "2026-08-20"),
            ("PHOTOS RETOUCHEES/2026/Décembre/Awa - 12 décembre/DSC_1.jpg", "2026-12-20"),
            // Quelqu'un a déjà son dossier, mais pas rangé dedans.
            ("CLIENTS/Inès/DSC_5.NEF", "2026-09-09"),
            ("CLIENTS/Inès/photos/DSC_6.jpg", "2026-09-09"),
        ]);
        apply_ok(&store, &root);
        assert_eq!(files(&root, ""), [
            "CLIENTS/Awa/PHOTOS/Shooting 1/RAW/DSC_7.NEF",
            "CLIENTS/Awa/PHOTOS/Shooting 2/RAW/DSC_1.JPG",
            "CLIENTS/Awa/PHOTOS/Shooting 2/RAW/DSC_1.NEF",
            "CLIENTS/Awa/PHOTOS/Shooting 2/SELECTION/DSC_1.NEF",
            "CLIENTS/Awa/VIDEOS/Tournage 1/RUSHES/C0001.MP4",
            "CLIENTS/Dalia/PHOTOS/Shooting 1/JPEG/DSC_4.jpg",
            "CLIENTS/Dalia/PHOTOS/Shooting 1/RAW/DSC_4.NEF",
            "CLIENTS/Inès/photos/Shooting 1/JPEG/DSC_6.jpg",
            "CLIENTS/Inès/photos/Shooting 1/RAW/DSC_5.NEF",
            "MARIAGES/Binta/PHOTOS/Shooting 1/RAW/DOT/DSC_3.NEF",
            "MODELES/Lyne/PHOTOS/Shooting 1/RAW/DSC_2.NEF",
            "PHOTOS RETOUCHEES/2026/Décembre/Awa - 12 décembre/DSC_1.jpg",
        ]);
        // Les mois et les années vidés sont proposés au ménage, jamais les dossiers de noms ni les retouches.
        let old = empty_dirs(&store, &root);
        assert!(old.iter().any(|d| d.ends_with("PHOTOS")) && old.iter().all(|d| !d.contains("CLIENTS/Awa") && !d.contains("RETOUCHEES")), "{old:?}");
        stable_then_back(&store, &root, &before);
    }

    #[test]
    fn a_name_corrected_afterwards_moves_the_whole_shooting() {
        let (root, store, before) = start("nom-corrige", &[
            ("CLIENT/aout/dalia/DSC_4.NEF", "2026-08-08"),
            ("CLIENT/aout/dalia/C0001.MP4", "2026-08-08"),
            ("CLIENTS/Awa/PHOTOS/Shooting 1/RAW/DSC_1.NEF", "2026-07-07"),
            ("CLIENTS/Awa/PHOTOS/Shooting 1/RAW/C0009.MP4", "2026-07-07"),
            ("Séances/Binta C1/Binta C1.cosessiondb", "2026-03-03"),
            ("Séances/Binta C1/Capture/DSC_8.NEF", "2026-03-03"),
        ]);
        let st = load_state(&store, &root).unwrap();
        let fix = |id: u32, name: &str| Edit { id, name: Some(name.into()), category: Some("client".into()), checked: Some(true), ..Default::default() };
        update(&store, &root, &[fix(by_origin(&st, "Séances").id, "Binta")], None).unwrap();
        apply_ok(&store, &root);
        assert_eq!(files(&root, "CLIENTS/"), [
            // Déjà rangé : seule la vidéo perdue dans les photos est partie.
            "Awa/PHOTOS/Shooting 1/RAW/DSC_1.NEF",
            "Awa/VIDEOS/Tournage 1/RUSHES/C0009.MP4",
            // Une séance Capture One reste entière.
            "Binta/PHOTOS/Shooting 1/Binta C1.cosessiondb",
            "Binta/PHOTOS/Shooting 1/Capture/DSC_8.NEF",
            "Dalia/PHOTOS/Shooting 1/RAW/DSC_4.NEF",
            "Dalia/VIDEOS/Tournage 1/RUSHES/C0001.MP4",
        ]);
        let st = load_state(&store, &root).unwrap();
        update(&store, &root, &[fix(by_origin(&st, "CLIENT/aout").id, "Awa")], None).unwrap();
        apply_ok(&store, &root);
        assert_eq!(files(&root, "CLIENTS/Awa/"), [
            "PHOTOS/Shooting 1/RAW/DSC_1.NEF",
            "PHOTOS/Shooting 2/RAW/DSC_4.NEF",
            "VIDEOS/Tournage 1/RUSHES/C0009.MP4",
            "VIDEOS/Tournage 2/RUSHES/C0001.MP4",
        ]);
        stable_then_back(&store, &root, &before);
    }

    #[test]
    fn a_wedding_without_a_name_waits() {
        let (root, store, _) = start("sans-nom", &[("MARIAGE/2026/DSC_1.NEF", "2026-06-06"), ("MARIAGE/2026/C1.MP4", "2026-06-06")]);
        let st = load_state(&store, &root).unwrap();
        assert!(st.units.iter().all(|u| u.held && !u.checked && u.reason.contains("sans nom")), "{:#?}", st.units);
        fs::remove_dir_all(root.parent().unwrap()).ok();
    }

    /// Coupé à chaque ligne du journal, repris, annulé : toujours le même disque.
    #[test]
    fn a_power_cut_while_sorting_by_name_loses_nothing() {
        let run = |cut: Option<usize>| -> (bool, Vec<String>) {
            let (root, store) = tmp("coupure-noms");
            his_drive(&root);
            drives::tests::register_named(&root, "baladeur");
            for (rel, date) in WEDDING {
                put(&root, rel, date);
            }
            put(&root, "PHOTOS/CLIENTS/2024/Mars/Awa - 02 mars/01_RAW/DSC_1.ARW", "2024-03-02");
            put(&root, "PHOTOS/CLIENTS/2024/Mars/Awa - 02 mars/04_LIVRAISON/Album/DSC_1.jpg", "2024-03-02");
            put(&root, "CLIENTS/Inès/DSC_5.NEF", "2026-09-09");
            let before = tree(&root);
            again(&store, &root);
            CRASH.with(|c| c.set(cut));
            let cut_now = std::panic::catch_unwind(|| apply(None, &store, &root, "").unwrap()).is_err();
            CRASH.with(|c| c.set(None));
            if cut_now {
                let rep = apply(None, &store, &root, "").unwrap();
                assert_eq!(rep.failed, 0, "coupure {cut:?} : {:?}", rep.errors);
            }
            let after = tree(&root).into_iter().map(|t| if t.contains(projects::FILE) { t.split(" = ").next().unwrap().to_string() } else { t }).collect();
            let r = undo_all(None, &store, &root, "").unwrap();
            assert!(r.failed.is_empty() && r.kept.is_empty() && r.missing.is_empty(), "coupure {cut:?} : {r:?}");
            assert_eq!(tree(&root), before, "coupure {cut:?}");
            fs::remove_dir_all(root.parent().unwrap()).ok();
            (cut_now, after)
        };
        let (_, all) = run(None);
        let step = if std::env::var("PLANCHE_TOUT").is_ok() { 1 } else { 5 };
        let mut k = 0;
        loop {
            let (cut, after) = run(Some(k));
            if !cut {
                break;
            }
            assert_eq!(after, all, "coupure après {k} lignes");
            k += step;
        }
        assert!(k > 30, "{k}");
    }
}

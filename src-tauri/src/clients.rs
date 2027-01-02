//! Clients : « + Nouveau client » (Stella, photo et vidéo), puis « ça, c'est Stella » : on montre un
//! dossier déjà copié et l'application trie photos, vidéos et retouches, chacune à sa place :
//! - photos brutes et sélection dans PHOTOS/MARIAGES/2026/Stella ;
//! - rushes, montage, musique dans VIDEOS/MARIAGES/2026/Stella ;
//! - retouches et vidéos finales dans le dossier à part (PHOTOS RETOUCHEES, VIDEOS EXPORTEES).
//!
//! Règles : rien n'est écrasé ni supprimé. Même disque : déplacement, annulable par
//! `fsops::undo_moves`. Autre disque : copie vérifiée, l'original reste en place.

use crate::drives::{self, Category, Layout};
use crate::{captureone, diskorg, files, fsops, online, projects, scan, shoots};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ClientReq {
    pub drive: String,
    /// client | mariage | evenement | perso
    pub category: String,
    pub name: String,
    /// AAAA-MM-JJ
    pub date: String,
    pub photo: bool,
    pub video: bool,
    /// Dossiers ou fichiers à ranger chez ce client.
    pub paths: Vec<String>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Dirs {
    pub photo_dir: Option<String>,
    pub video_dir: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Client {
    pub name: String,
    pub category: String,
    pub date: String,
    pub photo_dir: Option<String>,
    pub video_dir: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct AssignReport {
    pub photos: usize,
    pub videos: usize,
    /// Retouches et vidéos finales, rangées dans les dossiers à part.
    pub retouched: usize,
    pub others: usize,
    pub bytes: u64,
    pub copy: bool,
    pub photo_dir: Option<String>,
    pub video_dir: Option<String>,
    pub photo_exports: Option<String>,
    pub video_exports: Option<String>,
    pub moves: Vec<(String, String)>,
    pub failed: Vec<(String, String)>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Inside {
    pub files: usize,
    pub dirs: Vec<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Rescued {
    pub moved: usize,
    pub dest: String,
    pub moves: Vec<(String, String)>,
    pub failed: Vec<(String, String)>,
}

fn text(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn label(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| text(p))
}

// ---------- le client et ses dossiers ----------

/// Place d'un client sur un disque. Rien n'est créé tant que `ensure` n'est pas appelé.
struct Place {
    root: PathBuf,
    layout: Layout,
    cat: Category,
    name: String,
    date: String,
    ymd: (i32, u32, u32),
    /// Dossier photo, dossier vidéo.
    dirs: [PathBuf; 2],
    id: String,
}

fn place(req: &ClientReq) -> Result<Place, String> {
    let root = PathBuf::from(&req.drive);
    if req.drive.trim().is_empty() || !root.is_dir() {
        return Err("ce disque est introuvable : rebranchez-le".into());
    }
    let layout = drives::read_config(&root).ok_or("dites d'abord si ce disque est un baladeur ou une archive")?.layout;
    let cat = layout.category(&req.category).ok_or("type de projet inconnu")?;
    let ymd = projects::parse_date(&req.date).ok_or("date invalide")?;
    let name = req.name.trim().to_string();
    if files::sanitize(&name).is_empty() {
        return Err("écrivez le nom du client".into());
    }
    let (y, m, d) = ymd;
    let named = layout.tree() == drives::Tree::Nom;
    let folder = files::sanitize(&layout.folder_for(&cat.key, &name, y, m, d));
    let mut dirs = [false, true].map(|video| {
        if named {
            return drives::shoot_dir(&root, &layout, video, &cat, &name, y, m, d);
        }
        let parent = drives::shoot_parent(&root, &layout, video, &cat, &name, y, m, d);
        // « stella » tapé en minuscules : c'est le dossier « Stella » déjà là.
        let there = shoots::subdirs(&parent).into_iter().find(|s| shoots::fold(&label(s)) == shoots::fold(&folder));
        there.unwrap_or_else(|| parent.join(&folder))
    });
    let followed = |d: &Path| projects::load(d).is_some();
    if !dirs.iter().all(|d| followed(d)) {
        // Client d'un ancien rangement (semaines, « 12 - Décembre ») : on reprend ses dossiers.
        let known = list(&req.drive)?.into_iter().find(|c| {
            let same = c.category == req.category && c.date == req.date && shoots::fold(c.name.trim()) == shoots::fold(&name);
            let mine = |p: &Option<String>, d: &Path| p.as_deref().is_some_and(|p| Path::new(p) == d);
            same || mine(&c.photo_dir, &dirs[0]) || mine(&c.video_dir, &dirs[1])
        });
        if let Some(c) = known {
            for (i, p) in [c.photo_dir, c.video_dir].into_iter().enumerate() {
                if let Some(p) = p.filter(|_| !followed(&dirs[i])) {
                    dirs[i] = PathBuf::from(p);
                }
            }
        }
    }
    let id = dirs.iter().filter_map(|d| projects::load(d)).map(|p| p.id).find(|i| !i.is_empty())
        .unwrap_or_else(|| format!("{:016x}", xxhash_rust::xxh3::xxh3_64(format!("{name}{}{}{}", cat.key, req.date, projects::now()).as_bytes())));
    Ok(Place { root, layout, cat, name, date: req.date.clone(), ymd, dirs, id })
}

impl Place {
    /// Crée (ou retrouve) le dossier photo ou vidéo, ses sous-dossiers de travail et sa fiche.
    fn ensure(&self, video: bool) -> Result<PathBuf, String> {
        let l = &self.layout;
        let dir = self.dirs[video as usize].clone();
        if dir.is_dir() && l.raw_in_root {
            // « Sélection » déjà là vaut 02_SELECTION.
            for s in drives::work_dirs_to_create(l, &dir, video) {
                fs::create_dir_all(dir.join(s)).map_err(|e| e.to_string())?;
            }
        } else {
            let parent = dir.parent().ok_or("dossier invalide")?;
            drives::project_dir(parent, &self.cat, &label(&dir), l.subdirs(video), l.placeholders > 0)?;
        }
        if projects::load(&dir).is_none() {
            if dir.join(projects::FILE).exists() {
                return Err(format!("la fiche du projet « {} » est illisible", label(&dir)));
            }
            projects::save(&dir, &self.sheet(video))?;
        }
        projects::remember(&dir);
        Ok(dir)
    }

    /// Fiche du projet à créer, avec son propre dossier de retouches si une autre « Stella » du même
    /// jour a déjà pris « Stella - 12 décembre ».
    fn sheet(&self, video: bool) -> projects::Project {
        let n = projects::now();
        let mut sheet = projects::Project {
            id: self.id.clone(),
            name: self.name.clone(),
            client: self.name.clone(),
            category: self.cat.key.clone(),
            media: if video { "video" } else { "photo" }.into(),
            created: n,
            shoot_date: self.date.clone(),
            deadline_days: projects::default_deadline(&self.cat.key),
            status: "tri".into(),
            last_activity: n,
            ..Default::default()
        };
        projects::own_exports(&self.dirs[video as usize], &mut sheet);
        sheet
    }

    /// Dossier à part des retouches (ou vidéos finales), même si le projet n'existe pas encore : le
    /// même que celui que donnera sa fiche.
    fn exports(&self, video: bool) -> PathBuf {
        let dir = &self.dirs[video as usize];
        if projects::load(dir).is_some() {
            return projects::export_dir(dir);
        }
        if self.layout.tree() == drives::Tree::Nom {
            return dir.join(self.layout.finished_dir(video));
        }
        let own = self.sheet(video).exports;
        if !own.is_empty() {
            return self.root.join(own);
        }
        let (y, m, d) = self.ymd;
        self.root.join(self.layout.export_rel(video, &label(dir), y, m, d))
    }

    /// Dossier de travail (sélection, montage, assets) : celui déjà là, sinon celui de la fiche du disque.
    fn work_dir(&self, video: bool, is: fn(&str) -> bool, default: &str) -> PathBuf {
        let dir = &self.dirs[video as usize];
        let there = shoots::subdirs(dir).into_iter().find(|s| is(&label(s)));
        there.unwrap_or_else(|| dir.join(self.layout.subdirs(video).iter().find(|s| is(s)).map(String::as_str).unwrap_or(default)))
    }
}

pub fn create(req: &ClientReq) -> Result<Dirs, String> {
    if !req.photo && !req.video {
        return Err("choisissez photo, vidéo ou les deux".into());
    }
    let p = place(req)?;
    // MARIAGES/2026/Stella : un seul dossier par nom et par an. Une autre Stella (autre date) ne doit
    // pas se mélanger à la première : le photographe choisit.
    let dates: Vec<String> = p.dirs.iter().filter_map(|d| projects::load(d)).map(|x| x.shoot_date).filter(|d| !d.is_empty()).collect();
    if p.layout.by_client(&p.cat.key) && !dates.is_empty() && !dates.contains(&p.date) {
        let day = projects::parse_date(&dates[0]).map(|(y, m, d)| format!("{} {y}", drives::day_folder(m, d))).unwrap_or_else(|| dates[0].clone());
        return Err(format!("« {} » existe déjà cette année (séance du {day}). Pour lui ranger des fichiers : clic droit sur leur dossier, « C'est pour un client… ». Pour un autre client, écrivez un nom un peu différent", p.name));
    }
    let side = |on: bool, video: bool| if on { p.ensure(video).map(|d| Some(text(&d))) } else { Ok(None) };
    Ok(Dirs { photo_dir: side(req.photo, false)?, video_dir: side(req.video, true)? })
}

/// Clients d'un disque, photo et vidéo réunies (même fiche des deux côtés), les plus récents d'abord.
pub fn list(drive: &str) -> Result<Vec<Client>, String> {
    let root = Path::new(drive);
    let l = drives::read_config(root).ok_or("dites d'abord si ce disque est un baladeur ou une archive")?.layout;
    let mut out: Vec<(String, u64, Client)> = Vec::new();
    let mut seen = HashSet::new();
    // PHOTOS et VIDEOS, puis ses anciens dossiers principaux (WEDDING, CLIENT…) à la racine.
    let mut tops = vec![root.join(&l.photos), root.join(&l.videos)];
    tops.extend(shoots::subdirs(root).into_iter().filter(|d| matches!(shoots::classify(&label(d)), shoots::Kind::Category(_))));
    for (i, top) in tops.iter().enumerate() {
        let mut dirs = Vec::new();
        projects::find_projects(top, 6, &mut dirs);
        for d in dirs {
            let Some(p) = projects::load(&d).filter(|_| seen.insert(d.clone())) else { continue };
            let video = i == 1 || (i > 1 && p.media == "video");
            let path = Some(text(&d));
            let side = |c: &Client| if video { c.video_dir.is_none() } else { c.photo_dir.is_none() };
            if let Some((_, _, c)) = out.iter_mut().find(|(id, _, c)| !p.id.is_empty() && *id == p.id && side(c)) {
                if video { c.video_dir = path } else { c.photo_dir = path }
                continue;
            }
            let (photo_dir, video_dir) = if video { (None, path) } else { (path, None) };
            // Fiche sans date : celle de sa création, pour pouvoir quand même lui ranger des fichiers.
            let date = if projects::parse_date(&p.shoot_date).is_some() { p.shoot_date } else { files::ymd(p.created) };
            out.push((p.id, p.created, Client { name: p.name, category: p.category, date, photo_dir, video_dir }));
        }
    }
    out.sort_by(|a, b| b.2.date.cmp(&a.2.date).then(b.1.cmp(&a.1)).then(a.2.name.cmp(&b.2.name)));
    Ok(out.into_iter().map(|x| x.2).collect())
}

// ---------- lecture d'un dossier à ranger ----------

struct FileE {
    name: String,
    size: u64,
    kind: Option<&'static str>,
}

/// Un dossier lu, avec le nombre de photos et de vidéos (sous-dossiers compris).
#[derive(Default)]
struct Node {
    path: PathBuf,
    name: String,
    files: Vec<FileE>,
    dirs: Vec<Node>,
    raws: usize,
    images: usize,
    videos: usize,
    /// Session Capture One : ne se démonte pas.
    session: bool,
    /// Paquet d'un logiciel (.fcpbundle, .cocatalog…) ou dossier caché : jamais ouvert.
    sealed: bool,
}

impl Node {
    fn photos(&self) -> usize {
        self.raws + self.images
    }
    fn media(&self) -> usize {
        self.photos() + self.videos
    }
}

fn ext_of(name: &str) -> String {
    Path::new(name).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn stem_of(name: &str) -> &str {
    name.rfind('.').filter(|i| *i > 0).map(|i| &name[..i]).unwrap_or(name)
}

fn junk(name: &str) -> bool {
    diskorg::junk(name) || name == ".DS_Store" || name == "Thumbs.db" || name == "desktop.ini" || name.starts_with("._") || name == ".planche.json.tmp"
}

fn is_c1(name: &str) -> bool {
    name.eq_ignore_ascii_case("CaptureOne")
}

/// Lit un dossier et tout ce qu'il contient. `mute` : aperçus d'un logiciel, pas de vraies photos.
/// `fiches` reçoit les dossiers qui portent une fiche de projet.
fn read(dir: &Path, mute: bool, fiches: &mut Vec<PathBuf>, failed: &mut Vec<(String, String)>) -> Node {
    let mut n = Node { path: dir.to_path_buf(), name: label(dir), ..Default::default() };
    if n.name.starts_with('.') || diskorg::PACKAGES.contains(&ext_of(&n.name).as_str()) {
        n.sealed = true;
        return n;
    }
    let rd = match fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(e) => {
            failed.push((text(dir), format!("dossier illisible, laissé à sa place : {e}")));
            return n;
        }
    };
    let c1 = is_c1(&n.name);
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Ok(t) = e.file_type() else { continue };
        if t.is_symlink() {
            failed.push((name, "raccourci laissé à sa place".into()));
        } else if t.is_dir() {
            let f = shoots::fold(&name);
            let quiet = mute || f == "thmbnl" || (c1 && (f.starts_with("settings") || f == "cache"));
            n.dirs.push(read(&e.path(), quiet, fiches, failed));
        } else if name == projects::FILE {
            fiches.push(dir.to_path_buf());
        } else if !junk(&name) {
            let ext = ext_of(&name);
            n.session |= ext == "cosessiondb";
            n.files.push(FileE { size: e.metadata().map(|m| m.len()).unwrap_or(0), kind: scan::kind_of(&ext).filter(|_| !mute && !name.starts_with('.')), name });
        }
    }
    n.files.sort_by(|a, b| a.name.cmp(&b.name));
    n.dirs.sort_by(|a, b| a.name.cmp(&b.name));
    count(&mut n);
    // Dossier « CaptureOne » avec de vraies photos dedans : une session, pas de simples réglages.
    n.session |= c1 && n.media() > 0;
    n
}

fn count(n: &mut Node) {
    let of = |k: &[&str]| n.files.iter().filter(|f| f.kind.is_some_and(|x| k.contains(&x))).count();
    n.raws = of(&["raw"]) + n.dirs.iter().map(|d| d.raws).sum::<usize>();
    n.images = of(&["image", "psd"]) + n.dirs.iter().map(|d| d.images).sum::<usize>();
    n.videos = of(&["video"]) + n.dirs.iter().map(|d| d.videos).sum::<usize>();
}

/// Réglages, sous-titres, aperçus de caméra : ils suivent leur photo ou leur vidéo.
const SIDE_EXT: &[&str] = &["xmp", "cos", "cop", "cof", "cot", "pp3", "dop", "on1", "nksc", "acr", "thm", "srt", "vtt", "lrf", "lrv", "xml", "sav", "ancien", "s8dev", "s8ia"];
/// Musique, sons, étalonnage, titres : dans 03_ASSETS.
const ASSET_EXT: &[&str] = &["wav", "mp3", "aac", "aif", "aiff", "m4a", "flac", "ogg", "wma", "cube", "3dl", "look", "mogrt", "ffx", "prfpset"];
/// Fichiers de projet de montage : dans 02_MONTAGE.
const EDIT_EXT: &[&str] = &["prproj", "drp", "drt", "dra", "aep", "aepx", "veg", "kdenlive", "fcpxml", "edl"];
const ASSET_DIRS: &[&str] = &["asset", "assets", "musique", "musiques", "music", "audio", "audios", "son", "sons", "sound", "sounds", "sfx", "bruitages", "lut", "luts", "voixoff"];

fn is_assets(name: &str) -> bool {
    drives::work_core(name).starts_with("asset")
}

pub(crate) fn is_montage(name: &str) -> bool {
    matches!(drives::work_core(name).as_str(), "montage" | "montages")
}

/// « MONTAGE », « 03_ASSETS », « Musique » : ce qui sert à monter le film.
pub(crate) fn montage_dir(name: &str) -> bool {
    is_montage(name) || is_assets(name) || ASSET_DIRS.contains(&drives::work_core(name).as_str())
}

/// Dossier d'appareil : 100NIKON, 101SIXTN, 100_FUJI.
fn is_camera(name: &str) -> bool {
    let b = name.trim().as_bytes();
    b.len() == 8 && b[..3].iter().all(u8::is_ascii_digit) && b[3..].iter().all(|c| c.is_ascii_alphanumeric() || *c == b'_') && b[3..].iter().any(u8::is_ascii_alphabetic)
}

/// Dossier qui ne dit rien (RAW, 100NIKON, PHOTO, VIDEO, « Nouveau dossier (2) »…) : ses fichiers remontent d'un niveau.
fn says_nothing(name: &str) -> bool {
    const N: &[&str] = &[
        "raw", "raws", "brut", "bruts", "original", "originals", "originaux", "dcim", "photo", "photos", "image", "images", "video", "videos",
        "rush", "rushs", "rushes", "private", "m4root", "clip", "clips",
    ];
    let core = drives::work_core(name);
    let blank = core.trim_end_matches(|c: char| c.is_ascii_digit());
    is_camera(name) || N.contains(&core.as_str()) || ["nouveaudossier", "dossiersanstitre", "sanstitre", "untitledfolder", "newfolder"].contains(&blank)
}

/// Dossier de retouches ou d'exports d'après son nom, « Output » de Capture One compris.
fn is_exports(name: &str) -> bool {
    diskorg::is_finished_dir(name, true)
}

/// « Rendu », « Traité », « Master » : peut-être autre chose que des exports. Rien que des vidéos
/// nommées par la caméra dedans (C0001.MP4) : ce sont des rushes.
pub(crate) fn vague_exports(name: &str) -> bool {
    let ws = words(name);
    ws.iter().any(|w| ["rendu", "traite", "master"].iter().any(|k| w.starts_with(k)))
        && !ws.iter().any(|w| ["livr", "retouch", "export", "final", "photo", "image"].iter().any(|k| w.starts_with(k)))
}

fn only_rushes(n: &Node) -> bool {
    n.videos > 0 && n.photos() == 0 && !any_node(n, &|d| d.files.iter().any(|f| f.kind == Some("video") && !camera_stem(stem_of(&f.name))))
}

/// Même question pour un dossier du disque pas encore lu.
pub(crate) fn rushes_dir(dir: &Path) -> bool {
    only_rushes(&read(dir, false, &mut Vec::new(), &mut Vec::new()))
}

/// « Sélection finale », « Choix final », « Finale » : le photographe y met aussi ses RAW avec le JPEG
/// de l'appareil. « Livraison », « Retouches », « Export » : non, tout y est fini.
fn mixed_name(name: &str) -> bool {
    let ws = words(name);
    ws.iter().any(|w| w.starts_with("final") || w.starts_with("master") || w.starts_with("select") || w == "choix")
        && !ws.iter().any(|w| ["livr", "deliver", "retouch", "export", "rendu", "traite", "edit", "output", "envoi", "hd", "psd"].iter().any(|k| w.starts_with(k)))
}

/// Ce dossier (ou un sous-dossier) porte-t-il un de ces noms qui ne disent pas « retouché » ?
pub(crate) fn keeps_pairs(dir: &Path) -> bool {
    dir.ancestors().map(label).find(|n| is_exports(n)).is_some_and(|n| mixed_name(&n))
}

/// Ce JPEG a-t-il été enregistré par l'appareil en même temps que ce RAW ? Exporté, il est plus récent.
pub(crate) fn same_shot(jpeg: &Path, raw: &Path) -> bool {
    ["jpg", "jpeg", "heic", "heif", "hif"].contains(&ext_of(&label(jpeg)).as_str()) && mtime(jpeg) <= mtime(raw) + 30 * 60_000
}

/// JPEG de l'appareil à côté de son RAW, dans ce même dossier.
fn camera_twin(n: &Node, f: &FileE) -> bool {
    let st = stem_of(&f.name);
    n.files.iter().any(|x| x.kind == Some("raw") && stem_of(&x.name).eq_ignore_ascii_case(st) && same_shot(&n.path.join(&f.name), &n.path.join(&x.name)))
}

/// « Album », « Pour le client », « Tirages », « Instagram » : des photos finies, si aucun RAW n'est dedans.
pub(crate) fn is_client_dir(name: &str) -> bool {
    const DONE: &[&str] = &["album", "albums", "tirage", "tirages", "impression", "impressions", "imprimer", "print", "prints", "insta", "instagram", "facebook", "reseaux"];
    const WITH: &[&str] = &["photo", "photos", "image", "images", "pour", "le", "la", "les", "l", "a", "sociaux", "client", "clients", "cliente"];
    let ws = words(name);
    // « CLIENT », « Photos clients » : souvent un dossier principal.
    let pour = ws.iter().any(|w| w == "pour") && ws.iter().any(|w| w.starts_with("client"));
    (pour || ws.iter().any(|w| DONE.contains(&w.as_str()))) && ws.iter().all(|w| DONE.contains(&w.as_str()) || WITH.contains(&w.as_str()) || w.chars().all(|c| c.is_ascii_digit()))
}

fn words(name: &str) -> Vec<String> {
    shoots::fold(name).split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// Nom de fichier qui dit « fini » : « DSC_1-retouche », « DSC_1-Modifier », « Stella film final ».
fn done_stem(stem: &str) -> bool {
    let ws = words(stem);
    let has = |l: &[&str]| ws.iter().any(|w| l.contains(&w.as_str()));
    !has(&["non", "retoucher", "class", "masterclass"]) && !drives::finale_event(stem)
        && ws.iter().any(|w| ["retouch", "modifi", "livr", "export"].iter().any(|k| w.starts_with(k)) || ["edit", "edited", "edits", "final", "finale", "finals", "finales", "master"].contains(&w.as_str()))
}

fn is_tiff(name: &str) -> bool {
    ["tif", "tiff"].contains(&ext_of(name).as_str())
}

/// Nom donné par un scanner ou un labo : « Scan 1 », « img001 », « 000123 ». Un négatif scanné est un
/// original, pas une retouche.
fn scan_name(stem: &str) -> bool {
    let number = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit());
    let st = stem.trim();
    words(st).iter().any(|w| ["scan", "numeris", "negati", "argenti", "pellicul"].iter().any(|k| w.starts_with(k))) || st.strip_prefix("img").is_some_and(number) || number(st)
}

/// Ce TIFF est-il une photo finie ? Oui, sauf un scan ; et même un scan s'il porte le nom d'un RAW.
fn finished_tiff(n: &Node, stem: &str, raw: &dyn Fn(&str) -> bool) -> bool {
    raw(stem) || done_stem(stem) || !(scan_name(stem) || words(&n.name).iter().any(|w| ["scan", "numeris", "negati", "argenti"].iter().any(|k| w.starts_with(k))))
}

/// Photo retouchée ou vidéo finale d'après son nom ou son type : PSD, TIFF au milieu de RAW,
/// « DSC_1-retouche.jpg ». Le JPEG d'un RAW du même nom vient de l'appareil.
fn is_done(n: &Node, f: &FileE) -> bool {
    let st = stem_of(&f.name);
    match f.kind {
        // « titre.psd » au milieu de rushes : il sert au montage.
        Some("psd") => n.raws > 0 || n.videos == 0,
        Some("image") if n.raws > 0 && is_tiff(&f.name) => finished_tiff(n, st, &|s| n.files.iter().any(|x| x.kind == Some("raw") && stem_of(&x.name).eq_ignore_ascii_case(s))),
        Some("image") => done_stem(st) && !n.files.iter().any(|x| x.kind == Some("raw") && stem_of(&x.name).eq_ignore_ascii_case(st)),
        Some("video") => done_stem(st),
        _ => false,
    }
}

/// « 04_LIVRAISON », « Retouches », « Output » : le nom ne dit rien de plus que « retouches ».
/// « Livraison HD » ou « Stella final » si.
fn plain_exports(name: &str) -> bool {
    is_exports(name) && matches!(shoots::classify(name), shoots::Kind::Work | shoots::Kind::Generic) || ["output", "hd", "psd"].contains(&shoots::fold(name.trim()).as_str())
}

/// Dossier de retouches ou d'exports avec des photos ou des vidéos dedans. « Stella final » et ses
/// 500 NEF n'en est pas un, même si son nom le laisse croire.
fn holds_exports(n: &Node) -> bool {
    if vague_exports(&n.name) && only_rushes(n) {
        return false;
    }
    (n.media() > 0 && is_exports(&n.name) && (plain_exports(&n.name) || n.raws < n.images + n.videos))
        || (n.images > n.videos && n.raws * 2 < n.images && diskorg::is_finished_dir(&n.name, false))
        || (n.raws == 0 && n.images > 0 && is_client_dir(&n.name))
}

/// Dossier de montage Premiere, After Effects… : les liens du projet dépendent des dossiers à côté.
fn is_software_dir(n: &Node) -> bool {
    n.raws == 0 && n.videos > 0 && n.images <= n.videos && n.files.iter().any(|f| ["prproj", "aep", "aepx", "veg", "kdenlive"].contains(&ext_of(&f.name).as_str()))
}

// ---------- plan : où va chaque fichier ----------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Area {
    Photo = 0,
    Video,
    Selection,
    Assets,
    Montage,
    PhotoOut,
    VideoOut,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Zone {
    Normal,
    Selection,
    Out,
}

/// photos, vidéos, retouches, autres
type Counts = [usize; 4];

struct Item {
    src: PathBuf,
    dst: PathBuf,
    dir: bool,
    bytes: u64,
    n: Counts,
}

struct Member {
    src: PathBuf,
    /// Sous-dossier à côté de la photo (« CaptureOne/Settings153 »).
    sub: PathBuf,
    /// Fin du nom, après le nom de la photo (« .NEF », « .NEF.cos »).
    tail: String,
    size: u64,
    kind: Option<&'static str>,
    side: bool,
}

#[derive(Default)]
struct Plan {
    base: [PathBuf; 7],
    /// Nom du dossier d'origine, gardé comme sous-dossier là où le client a déjà des fichiers.
    prefix: PathBuf,
    keep_name: [bool; 7],
    client: String,
    has_video: bool,
    /// Compare les fichiers en entier (vrai pour agir, faux pour l'aperçu).
    exact: bool,
    copy: bool,
    items: Vec<Item>,
    /// Déjà à destination à l'identique : laissés à leur place.
    left: usize,
    /// Ce qui reste volontairement à sa place : (nom, raison).
    notes: Vec<(String, String)>,
    used: [bool; 7],
    taken: HashMap<String, PathBuf>,
    used_dirs: HashSet<String>,
    /// Photos déjà présentes (ou prévues) par dossier de destination et par nom sans extension.
    stems: HashMap<PathBuf, HashMap<String, Vec<(String, u64)>>>,
}

fn key(p: &Path) -> String {
    p.to_string_lossy().to_lowercase()
}

fn mtime(p: &Path) -> u64 {
    fs::metadata(p).map(|m| scan::ms(m.modified())).unwrap_or(0)
}

impl Plan {
    fn at(&self, a: Area, rel: &Path) -> PathBuf {
        let b = &self.base[a as usize];
        if self.keep_name[a as usize] { b.join(&self.prefix).join(rel) } else { b.join(rel) }
    }

    fn same(&self, a: &Path, b: &Path) -> bool {
        let size = |p: &Path| fs::metadata(p).map(|m| m.len()).ok();
        // L'aperçu ne relit pas les gros fichiers : taille et date suffisent pour l'annoncer.
        if self.exact || size(a).is_some_and(|n| n < 1 << 20) {
            return online::same_content(a, b);
        }
        size(a).is_some() && size(a) == size(b) && mtime(a).abs_diff(mtime(b)) < 2000
    }

    /// Une AUTRE photo porte-t-elle déjà ce nom avec une autre extension (carte différente) ? Le RAW et
    /// le JPEG d'une même prise, enregistrés au même instant, vont ensemble.
    fn other_shot(&mut self, dir: &Path, stem: &str, members: &[Member]) -> bool {
        let names = self.stems.entry(dir.to_path_buf()).or_insert_with(|| {
            let mut m: HashMap<String, Vec<(String, u64)>> = HashMap::new();
            for e in fs::read_dir(dir).into_iter().flatten().flatten() {
                let n = e.file_name().to_string_lossy().to_lowercase();
                if scan::kind_of(&ext_of(&n)).is_some() && !n.starts_with('.') {
                    m.entry(stem_of(&n).to_string()).or_default().push((n.clone(), mtime(&e.path())));
                }
            }
            m
        });
        let Some(there) = names.get(&stem.to_lowercase()) else { return false };
        let mine: Vec<(String, u64)> = members.iter().filter(|m| m.kind.is_some()).map(|m| (format!("{stem}{}", m.tail).to_lowercase(), mtime(&m.src))).collect();
        there.iter().any(|(n, t)| !mine.iter().any(|(k, u)| k == n || t.abs_diff(*u) < 10_000))
    }

    /// Range une prise de vue (RAW, JPEG, réglages) sous un même nom, libre pour tous ses fichiers :
    /// « DSC_0001 », sinon « DSC_0001 (2) »… Déjà là à l'identique : rien à faire.
    fn put(&mut self, area: Area, rel: &Path, stem: &str, members: Vec<Member>) {
        let mut dir = self.at(area, rel);
        // Shooting rangé par nom : les TIFF et les PSD dans « TIF », le reste dans « JPEG ».
        let jpeg = self.base[Area::PhotoOut as usize].clone();
        if area == Area::PhotoOut && label(&jpeg) == drives::JPEG {
            let heavy = |m: &Member| m.kind.is_some() && (m.kind == Some("psd") || is_tiff(&format!("a{}", m.tail)));
            if members.iter().any(heavy) {
                if members.iter().any(|m| m.kind.is_some() && !heavy(m)) {
                    let (a, b): (Vec<Member>, Vec<Member>) = members.into_iter().partition(heavy);
                    self.put(area, rel, stem, a);
                    return self.put(area, rel, stem, b);
                }
                dir = jpeg.with_file_name(drives::TIF).join(dir.strip_prefix(&jpeg).unwrap_or(rel));
            }
        }
        let medias = members.iter().filter(|m| m.kind.is_some()).count();
        for i in 1..100_000 {
            let st = if i == 1 { stem.to_string() } else { format!("{stem} ({i})") };
            // 0 : libre, 1 : déjà là à l'identique, 2 : pris par un autre fichier
            let state: Vec<(PathBuf, u8)> = members.iter().map(|m| {
                let t = dir.join(&m.sub).join(format!("{st}{}", m.tail));
                let there = self.taken.get(&key(&t)).cloned().or_else(|| fs::symlink_metadata(&t).is_ok().then(|| t.clone()));
                let s = there.map(|p| if self.same(&m.src, &p) { 1 } else { 2 }).unwrap_or(0);
                (t, s)
            }).collect();
            let all_there = medias > 0 && members.iter().zip(&state).all(|(m, s)| m.kind.is_none() || s.1 == 1);
            let needs_check = medias > 0 || members.iter().any(|m| ext_of(&m.tail) == "xmp" || m.tail.eq_ignore_ascii_case(".xmp"));
            if !all_there && (state.iter().any(|s| s.1 == 2) || (needs_check && self.other_shot(&dir, &st, &members))) {
                continue;
            }
            for (m, (t, s)) in members.into_iter().zip(state) {
                if s == 2 {
                    self.notes.push((text(&m.src), "réglages différents de ceux déjà rangés pour cette photo : laissés à leur place".into()));
                    continue;
                }
                if s == 1 {
                    self.left += 1;
                    continue;
                }
                let mut n = Counts::default();
                match (area, m.kind) {
                    (Area::PhotoOut | Area::VideoOut, Some(_)) => n[2] = 1,
                    (_, Some("video")) => n[1] = 1,
                    (Area::Photo | Area::Selection, Some(_)) => n[0] = 1,
                    _ if m.side => {}
                    _ => n[3] = 1,
                }
                if m.kind.is_some() {
                    let e = self.stems.entry(dir.clone()).or_default().entry(st.to_lowercase()).or_default();
                    e.push((label(&t).to_lowercase(), mtime(&m.src)));
                }
                self.push(area, Item { src: m.src, dst: t, dir: false, bytes: m.size, n });
            }
            return;
        }
    }

    fn push(&mut self, area: Area, it: Item) {
        self.used[area as usize] = true;
        self.taken.insert(key(&it.dst), it.src.clone());
        for a in it.dst.ancestors().skip(1) {
            if !self.used_dirs.insert(key(a)) {
                break;
            }
        }
        self.items.push(it);
    }

    /// Un fichier seul (document, musique…).
    fn put_one(&mut self, area: Area, rel: &Path, n: &Node, f: &FileE, sub: &Path) {
        let st = stem_of(&f.name).to_string();
        let ext = ext_of(&f.name);
        let side = SIDE_EXT.contains(&ext.as_str()) || f.name.starts_with('.') || ext == "cosessiondb" || !sub.as_os_str().is_empty();
        let m = Member { src: n.path.join(&f.name), sub: sub.to_path_buf(), tail: f.name[st.len()..].to_string(), size: f.size, kind: f.kind, side };
        self.put(area, rel, &st, vec![m]);
    }

    /// Fichiers posés directement dans un dossier : les prises de vue avec leurs réglages, puis le reste.
    fn put_files(&mut self, n: &Node, rel: &Path, vrel: &Path, zone: Zone, dom_video: bool) {
        // Prise de vue : (retouche ou film fini ?, vidéo ?, nom sans extension) -> fichiers. Une retouche
        // posée au milieu des RAW (DSC_1.psd, DSC_1-Modifier.tif) va dans le dossier à part.
        type Shot = (bool, bool, String);
        let mut shots: BTreeMap<Shot, (String, Vec<Member>)> = BTreeMap::new();
        // « dsc_0001.nef » -> sa prise de vue.
        let mut full: HashMap<String, Shot> = HashMap::new();
        let pairs = zone == Zone::Out && keeps_pairs(&n.path);
        for f in n.files.iter().filter(|f| f.kind.is_some()) {
            let st = stem_of(&f.name);
            let out = match zone {
                // Dans « Retouches », un RAW (et son JPEG de l'appareil dans « Sélection finale ») reste
                // une photo brute.
                Zone::Out => f.kind != Some("raw") && !(pairs && camera_twin(n, f)),
                _ => is_done(n, f),
            };
            let k = (out, f.kind == Some("video"), st.to_lowercase());
            full.insert(f.name.to_lowercase(), k.clone());
            shots.entry(k).or_insert_with(|| (st.to_string(), Vec::new())).1
                .push(Member { src: n.path.join(&f.name), sub: PathBuf::new(), tail: f.name[st.len()..].to_string(), size: f.size, kind: f.kind, side: false });
        }
        // Compagnon d'une prise : « DSC_1.xmp », « DSC_1.NEF.cos », « C0001.srt », « C0001M01.XML ».
        let owner = |name: &str| -> Option<Shot> {
            let low = name.to_lowercase();
            let mut cur = low.as_str();
            while let Some(i) = cur.rfind('.').filter(|i| *i > 0) {
                cur = &cur[..i];
                if let Some(k) = full.get(cur) {
                    return Some(k.clone());
                }
            }
            let (st, ext) = (stem_of(&low), ext_of(&low));
            if EDIT_EXT.contains(&ext.as_str()) {
                return None;
            }
            let video_first = ["thm", "srt", "vtt", "lrf", "lrv", "xml", "wav", "sav"].contains(&ext.as_str());
            [(false, video_first), (false, !video_first), (true, video_first), (true, !video_first)].into_iter().map(|(d, v)| (d, v, st.to_string())).find(|k| shots.contains_key(k)).or_else(|| {
                let b = st.as_bytes();
                let sony = b.len() > 3 && ext == "xml" && b[b.len() - 3] == b'm' && b[b.len() - 2..].iter().all(u8::is_ascii_digit);
                let base = sony.then(|| st[..st.len() - 3].to_string())?;
                [false, true].into_iter().map(|d| (d, true, base.clone())).find(|k| shots.contains_key(k))
            })
        };
        let mut found: Vec<(Shot, Member)> = Vec::new();
        let mut loose: Vec<(&Node, &FileE, PathBuf)> = Vec::new();
        let mut follow = |d: &Node, f: &FileE, sub: &Path| -> bool {
            let Some(k) = owner(&f.name) else { return false };
            let Some(tail) = f.name.get(shots[&k].0.len()..) else { return false };
            let side = SIDE_EXT.contains(&ext_of(&f.name).as_str()) || !sub.as_os_str().is_empty();
            found.push((k, Member { src: d.path.join(&f.name), sub: sub.to_path_buf(), tail: tail.to_string(), size: f.size, kind: None, side }));
            true
        };
        for f in n.files.iter().filter(|f| f.kind.is_none()) {
            if !follow(n, f, Path::new("")) {
                loose.push((n, f, PathBuf::new()));
            }
        }
        // Réglages Capture One : ils suivent leurs photos, même renommées.
        for c in n.dirs.iter().filter(|d| is_c1(&d.name) && !d.session) {
            let mut stack = vec![(c, PathBuf::from(&c.name))];
            while let Some((d, sub)) = stack.pop() {
                for f in &d.files {
                    if !follow(d, f, &sub) {
                        loose.push((d, f, sub.clone()));
                    }
                }
                stack.extend(d.dirs.iter().map(|x| (x, sub.join(&x.name))));
            }
        }
        for (k, m) in found {
            if let Some(s) = shots.get_mut(&k) {
                s.1.push(m);
            }
        }
        let area = |video: bool| match (zone, video) {
            (Zone::Out, false) => Area::PhotoOut,
            (Zone::Out, true) => Area::VideoOut,
            (Zone::Selection, false) => Area::Selection,
            (_, true) => Area::Video,
            (Zone::Normal, false) => Area::Photo,
        };
        let way = |video: bool| if video { vrel } else { rel };
        for ((done, video, _), (stem, members)) in shots {
            let a = match (done, zone) {
                (true, _) => [Area::PhotoOut, Area::VideoOut][video as usize],
                (false, Zone::Out) => Area::Photo,
                _ => area(video),
            };
            self.put(a, way(video), &stem, members);
        }
        for (d, f, sub) in loose {
            let ext = ext_of(&f.name);
            if !sub.as_os_str().is_empty() {
                self.put_one(area(false), rel, d, f, &sub);
            } else if zone != Zone::Out && self.has_video && ASSET_EXT.contains(&ext.as_str()) {
                self.put_one(Area::Assets, vrel, d, f, &sub);
            } else if zone != Zone::Out && self.has_video && EDIT_EXT.contains(&ext.as_str()) {
                self.put_one(Area::Montage, vrel, d, f, &sub);
            } else {
                self.put_one(area(dom_video), way(dom_video), d, f, &sub);
            }
        }
    }

    /// Nom gardé pour un sous-dossier : rien pour RAW ou 100NIKON, ni pour le nom du client.
    fn sub_name(&self, name: &str) -> PathBuf {
        let s = files::sanitize(name);
        if says_nothing(name) || shoots::fold(&s) == shoots::fold(&self.client) { PathBuf::new() } else { PathBuf::from(if s.is_empty() { name } else { &s }) }
    }

    fn walk(&mut self, n: &Node, rel: &Path, vrel: &Path, zone: Zone, dom_video: bool) {
        let dom = if n.media() > 0 { n.videos > n.photos() } else { dom_video };
        self.put_files(n, rel, vrel, zone, dom);
        for c in n.dirs.iter().filter(|d| d.session || !is_c1(&d.name)) {
            self.dispatch(c, rel, vrel, zone, dom, false);
        }
    }

    /// Un dossier trouvé (ou choisi : `top`) : retouches, sélection, session, montage ou photos.
    fn dispatch(&mut self, c: &Node, rel: &Path, vrel: &Path, zone: Zone, dom: bool, top: bool) {
        let empty = Path::new("");
        let join = |r: &Path, s: PathBuf| if top || s.as_os_str().is_empty() { r.to_path_buf() } else { r.join(s) };
        let f = shoots::fold(c.name.trim());
        let out = if zone == Zone::Out { Some(Area::PhotoOut) } else { None };
        if c.sealed {
            let ext = ext_of(&c.name);
            let photo_lib = ["photoslibrary", "aplibrary", "lrlibrary", "lrdata", "cocatalog"].contains(&ext.as_str());
            let a = out.unwrap_or(if self.has_video && !photo_lib && !c.name.starts_with('.') { Area::Montage } else { Area::Photo });
            return self.unit(a, if a == Area::Montage { vrel } else { rel }, c, top);
        }
        if zone != Zone::Out && holds_exports(c) {
            let r = if plain_exports(&c.name) { rel.to_path_buf() } else { join(rel, self.sub_name(&c.name)) };
            return self.walk(c, &r, &r, Zone::Out, dom);
        }
        if c.session {
            return self.session(c, rel, vrel, zone, dom, top);
        }
        if zone == Zone::Out {
            let r = join(rel, self.sub_name(&c.name));
            return self.walk(c, &r, &r, zone, dom);
        }
        if is_c1(&c.name) {
            // Réglages Capture One choisis seuls : à côté des photos du client.
            return self.settings_only(c);
        }
        // Caméra : vignettes Sony, cartes AVCHD et Canon XF, dont les fichiers se lisent ensemble.
        if f == "thmbnl" || (["avchd", "bdmv", "contents", "xdroot"].contains(&f.as_str()) && c.videos > 0 && c.photos() == 0) {
            let a = if self.has_video { Area::Video } else { Area::Photo };
            return self.unit(a, if self.has_video { vrel } else { rel }, c, false);
        }
        if self.has_video && c.raws == 0 && zone == Zone::Normal {
            if is_montage(&c.name) || is_assets(&c.name) {
                let a = if is_montage(&c.name) { Area::Montage } else { Area::Assets };
                for x in c.files.iter() {
                    let film = x.kind == Some("video") && is_done(c, x);
                    self.put_one(if film { Area::VideoOut } else { a }, vrel, c, x, empty);
                }
                for d in &c.dirs {
                    if holds_exports(d) {
                        self.dispatch(d, rel, vrel, zone, dom, false);
                    } else {
                        self.unit(a, vrel, d, false);
                    }
                }
                return;
            }
            if ASSET_DIRS.contains(&drives::work_core(&c.name).as_str()) {
                return self.unit(Area::Assets, vrel, c, top);
            }
            if is_software_dir(c) {
                return self.unit(Area::Montage, vrel, c, top);
            }
        }
        if zone == Zone::Normal && captureone::is_selection(&c.name) {
            let r = join(vrel, PathBuf::from(files::sanitize(&c.name)));
            return self.walk(c, empty, &r, Zone::Selection, dom);
        }
        let s = self.sub_name(&c.name);
        self.walk(c, &join(rel, s.clone()), &join(vrel, s), zone, dom);
    }

    fn settings_only(&mut self, c: &Node) {
        let mut stack = vec![(c, PathBuf::from(&c.name))];
        while let Some((d, sub)) = stack.pop() {
            for f in &d.files {
                self.put_one(Area::Photo, Path::new(""), d, f, &sub);
            }
            stack.extend(d.dirs.iter().map(|x| (x, sub.join(&x.name))));
        }
    }

    /// Session Capture One : gardée entière avec les photos. Seuls sortent un dossier de retouches et un
    /// dossier qui ne contient que des vidéos : la session n'en a pas besoin.
    fn session(&mut self, c: &Node, rel: &Path, vrel: &Path, zone: Zone, dom: bool, top: bool) {
        let area = match zone {
            Zone::Out if c.raws == 0 => Area::PhotoOut,
            Zone::Out => Area::Photo,
            Zone::Selection => Area::Selection,
            Zone::Normal => Area::Photo,
        };
        if !(top && !self.keep_name[area as usize]) {
            return self.unit(area, rel, c, top);
        }
        // Seul dossier choisi, client encore vide : la session prend directement place chez lui.
        for f in &c.files {
            self.put_one(area, rel, c, f, Path::new(""));
        }
        for d in &c.dirs {
            if self.leaves_session(d) {
                self.dispatch(d, rel, vrel, Zone::Normal, dom, false);
            } else {
                self.unit(area, rel, d, false);
            }
        }
    }

    fn leaves_session(&self, d: &Node) -> bool {
        !is_c1(&d.name) && !d.sealed && (holds_exports(d) || (d.videos > 0 && d.photos() == 0))
    }

    /// Dossier déplacé en entier, sans toucher à ce qu'il contient, sauf ses exports (à part).
    fn unit(&mut self, area: Area, rel: &Path, c: &Node, top: bool) {
        // Choisi à la main : son nom est déjà celui du dossier.
        let keep = std::mem::take(&mut self.keep_name[area as usize]);
        let mut skip: Vec<PathBuf> = Vec::new();
        if area != Area::PhotoOut && area != Area::VideoOut {
            // « CaptureOne/Output » : aussi des exports.
            let mut stack: Vec<&Node> = c.dirs.iter().flat_map(|d| if is_c1(&d.name) { d.dirs.iter().filter(|x| holds_exports(x)).collect() } else { vec![d] }).collect();
            while let Some(d) = stack.pop() {
                if holds_exports(d) || (c.session && self.leaves_session(d)) {
                    skip.push(d.path.clone());
                    self.dispatch(d, Path::new(""), Path::new(""), Zone::Normal, false, false);
                } else if !c.session {
                    stack.extend(d.dirs.iter());
                }
            }
        }
        if !top {
            self.keep_name[area as usize] = keep;
        }
        let parent = self.at(area, rel);
        self.keep_name[area as usize] = keep;
        // Tout ce qu'il contient, sauf ce qui vient de sortir.
        let mut all: Vec<(PathBuf, u64, Option<&'static str>)> = Vec::new();
        if c.sealed {
            all = sealed_files(&c.path);
        } else {
            let mut stack = vec![c];
            while let Some(d) = stack.pop() {
                all.extend(d.files.iter().map(|f| (d.path.join(&f.name), f.size, f.kind)));
                for x in d.dirs.iter().filter(|x| !skip.contains(&x.path)) {
                    if x.sealed {
                        all.extend(sealed_files(&x.path));
                    } else {
                        stack.push(x);
                    }
                }
            }
        }
        if all.is_empty() {
            return;
        }
        let name = Some(files::sanitize(&c.name)).filter(|s| !s.is_empty()).unwrap_or_else(|| c.name.clone());
        let rel_of = |p: &Path| p.strip_prefix(&c.path).map(Path::to_path_buf).unwrap_or_default();
        let mut dst = parent.join(&name);
        for i in 2..100_000 {
            let busy = self.taken.contains_key(&key(&dst)) || self.used_dirs.contains(&key(&dst));
            // Copie recommencée après une coupure : même dossier, on complète.
            let resume = self.copy && dst.is_dir() && all.iter().all(|(p, _, _)| { let t = dst.join(rel_of(p)); !t.exists() || self.same(p, &t) });
            if !busy && (resume || fs::symlink_metadata(&dst).is_err() || (dst.is_dir() && !diskorg::has_files(&dst) && shoots::subdirs(&dst).is_empty())) {
                break;
            }
            dst = parent.join(match name.rfind('.').filter(|i| *i > 0 && c.sealed) {
                Some(k) => format!("{} ({i}){}", &name[..k], &name[k..]),
                None => format!("{name} ({i})"),
            });
        }
        let counts = |p: &Path, k: Option<&str>| -> Counts {
            match k {
                _ if c.sealed => [0; 4],
                Some(_) if matches!(area, Area::PhotoOut | Area::VideoOut) => [0, 0, 1, 0],
                Some("video") => [0, 1, 0, 0],
                Some(_) if matches!(area, Area::Photo | Area::Selection) => [1, 0, 0, 0],
                None if c.session || SIDE_EXT.contains(&ext_of(&label(p)).as_str()) || label(p).starts_with('.') || shoots::fold(&c.name) == "thmbnl" => [0; 4],
                _ => [0, 0, 0, 1],
            }
        };
        let add = |a: Counts, b: Counts| -> Counts { std::array::from_fn(|i| a[i] + b[i]) };
        // Un paquet (.fcpbundle) compte pour un.
        let start: Counts = if c.sealed && !c.name.starts_with('.') { [0, 0, 0, 1] } else { [0; 4] };
        if !self.copy {
            let n = all.iter().fold(start, |a, (p, _, k)| add(a, counts(p, *k)));
            let bytes = all.iter().map(|x| x.1).sum();
            return self.push(area, Item { src: c.path.clone(), dst, dir: true, bytes, n });
        }
        let mut first = start;
        for (p, size, k) in all {
            let t = dst.join(rel_of(&p));
            if t.exists() {
                self.left += 1;
                continue;
            }
            let n = add(std::mem::take(&mut first), counts(&p, k));
            self.push(area, Item { src: p, dst: t, dir: false, bytes: size, n });
        }
    }

    /// Déplace (ou copie) tout ce qui est prévu. Renvoie ce qui a vraiment été fait.
    fn run(&mut self, app: Option<&AppHandle>, moves: &mut Vec<(String, String)>, failed: &mut Vec<(String, String)>) -> (Counts, u64) {
        let (mut done, mut bytes) = (Counts::default(), 0);
        let items = std::mem::take(&mut self.items);
        let total = items.len();
        let mut in_a_row = 0;
        for (i, it) in items.iter().enumerate() {
            let name = label(&it.src);
            // Un déplacement est instantané : inutile d'annoncer chaque fichier.
            if let Some(app) = app.filter(|_| self.copy || i % 20 == 0) {
                let _ = app.emit("copy-progress", files::Progress::new(i, total, name.clone()));
            }
            let r = (|| -> Result<PathBuf, String> {
                let parent = it.dst.parent().ok_or("dossier invalide")?;
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                let there = fs::symlink_metadata(&it.dst).is_ok();
                if there && !it.dir {
                    return Err("un autre fichier du même nom vient d'arriver à cette place : laissé où il est".into());
                }
                // Dossier vide du même nom (reste d'un rangement annulé) : il cède sa place.
                let there = there && fs::remove_dir(&it.dst).is_err();
                let dst = if there { fsops::unique(it.dst.clone()) } else { it.dst.clone() };
                if self.copy {
                    files::copy_verified(&it.src, &dst)?;
                } else {
                    fsops::move_one(&it.src, &dst).map_err(|e| e.to_string())?;
                }
                Ok(dst)
            })();
            match r {
                Ok(dst) => {
                    in_a_row = 0;
                    bytes += it.bytes;
                    done = std::array::from_fn(|k| done[k] + it.n[k]);
                    if !self.copy {
                        moves.push((text(&it.src), text(&dst)));
                        // « ._DSC_1.NEF » (étiquettes du Finder, disque exFAT) suit sa photo.
                        let (a, b) = (double_of(&it.src), double_of(&dst));
                        if a.is_file() && !b.exists() && fs::rename(&a, &b).is_ok() {
                            moves.push((text(&a), text(&b)));
                        }
                    }
                }
                Err(e) => {
                    failed.push((name, e));
                    in_a_row += 1;
                    // Disque plein ou débranché : inutile d'essayer les milliers de fichiers suivants.
                    if in_a_row >= 10 && i + 1 < total {
                        failed.push((format!("{} autres fichiers", total - i - 1), "arrêté : le disque refuse les fichiers (plein ou débranché ?). Ils n'ont pas bougé".into()));
                        break;
                    }
                }
            }
        }
        if let Some(app) = app {
            let _ = app.emit("copy-progress", files::Progress::new(total, total, ""));
        }
        (done, bytes)
    }
}

fn double_of(p: &Path) -> PathBuf {
    p.with_file_name(format!("._{}", label(p)))
}

fn sealed_files(dir: &Path) -> Vec<(PathBuf, u64, Option<&'static str>)> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).into_iter().flatten().flatten() {
            match e.file_type() {
                Ok(t) if t.is_dir() => stack.push(e.path()),
                Ok(_) => out.push((e.path(), e.metadata().map(|m| m.len()).unwrap_or(0), None)),
                Err(_) => {}
            }
        }
    }
    out
}

// ---------- ranger chez un client ----------

/// Même disque : un déplacement suffit.
pub(crate) fn same_disk(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        matches!((fs::metadata(a), fs::metadata(b)), (Ok(x), Ok(y)) if x.dev() == y.dev())
    }
    #[cfg(not(unix))]
    {
        let disk = |p: &Path| p.components().next().map(|c| c.as_os_str().to_string_lossy().to_lowercase());
        disk(a).is_some() && disk(a) == disk(b)
    }
}

pub(crate) fn is_disk(p: &Path) -> bool {
    p.parent().is_none() || p.parent() == Some(Path::new("/Volumes")) || drives::marker_path(p).exists() || drives::mounted().iter().any(|(_, m)| m == p)
}

/// Un dossier au-dessus est-il un dossier de retouches (« PHOTO RETOUCHE/Décembre/Stella ») ?
fn under_exports(p: &Path) -> bool {
    p.ancestors().skip(1).take_while(|a| !is_disk(a)).any(|a| is_exports(&label(a)))
}

/// Fichiers choisis un par un dans un même dossier, avec leurs réglages (.xmp, Capture One). Un
/// réglage partagé avec une photo laissée là (RAW dont on ne prend que le JPEG) reste avec elle.
fn picked_files(parent: &Path, names: &[String], failed: &mut Vec<(String, String)>) -> Node {
    let chosen: HashSet<String> = names.iter().map(|n| n.to_lowercase()).collect();
    let mut n = Node { path: parent.to_path_buf(), name: label(parent), ..Default::default() };
    let mut others = HashSet::new();
    let entry = |name: String, p: &Path| FileE { size: fs::metadata(p).map(|m| m.len()).unwrap_or(0), kind: scan::kind_of(&ext_of(&name)), name };
    let mut sides = Vec::new();
    for e in fs::read_dir(parent).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if junk(&name) || !e.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let f = entry(name, &e.path());
        if chosen.contains(&f.name.to_lowercase()) {
            n.files.push(f);
        } else if f.kind.is_some() {
            others.insert(stem_of(&f.name).to_lowercase());
        } else if SIDE_EXT.contains(&ext_of(&f.name).as_str()) {
            sides.push(f);
        }
    }
    let stems: HashSet<String> = n.files.iter().filter(|f| f.kind.is_some()).map(|f| stem_of(&f.name).to_lowercase()).collect();
    let mine = |name: &str| {
        let low = name.to_lowercase();
        let mut cur = low.as_str();
        while let Some(i) = cur.rfind('.').filter(|i| *i > 0) {
            cur = &cur[..i];
            if chosen.contains(cur) {
                return true;
            }
        }
        stems.contains(stem_of(&low)) && !others.contains(stem_of(&low))
    };
    n.files.extend(sides.into_iter().filter(|f| mine(&f.name)));
    n.files.sort_by(|a, b| a.name.cmp(&b.name));
    if let Some(c1) = shoots::subdirs(parent).into_iter().find(|d| is_c1(&label(d))) {
        let mut c = read(&c1, true, &mut Vec::new(), failed);
        fn keep(d: &mut Node, mine: &dyn Fn(&str) -> bool) {
            d.files.retain(|f| mine(&f.name));
            d.dirs.iter_mut().for_each(|x| keep(x, mine));
        }
        keep(&mut c, &mine);
        n.dirs.push(c);
    }
    count(&mut n);
    n
}

/// Le dossier a-t-il déjà des fichiers, à part sa fiche et ses dossiers de travail ?
fn filled(dir: &Path) -> bool {
    fs::read_dir(dir).into_iter().flatten().flatten().any(|e| {
        let n = e.file_name().to_string_lossy().into_owned();
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            !captureone::is_selection(&n) && !is_montage(&n) && !is_assets(&n) && !is_exports(&n) && diskorg::has_files(&e.path())
        } else {
            !junk(&n) && !n.starts_with(projects::FILE)
        }
    })
}

fn any_node(n: &Node, f: &dyn Fn(&Node) -> bool) -> bool {
    f(n) || n.dirs.iter().any(|d| any_node(d, f))
}

/// Ce qui a été montré : dossiers (avec les retouches repérées) et fichiers choisis un par un.
struct Sources {
    /// (contenu, dossier de retouches ?, dossier entier choisi ?)
    nodes: Vec<(Node, bool, bool)>,
    /// Dossiers qui portaient une fiche de projet.
    fiches: Vec<PathBuf>,
    /// Leurs retouches, déjà dans le dossier à part : elles suivent chez le client.
    apart: Vec<PathBuf>,
    failed: Vec<(String, String)>,
}

fn sources(p: &Place, paths: &[String]) -> Result<Sources, String> {
    drives::check_off_limits(&paths.iter().map(|s| s.trim()).collect::<Vec<_>>())?;
    let mut list: Vec<PathBuf> = Vec::new();
    for s in paths {
        let q = PathBuf::from(s.trim());
        let md = fs::symlink_metadata(&q).map_err(|_| format!("« {} » est introuvable", label(&q)))?;
        if md.file_type().is_symlink() {
            return Err(format!("« {} » est un raccourci : choisissez le vrai dossier", label(&q)));
        }
        if md.is_dir() && is_disk(&q) {
            return Err(format!("« {} » est un disque entier : ouvrez-le et choisissez le dossier de {}", label(&q), p.name));
        }
        let mine: Vec<PathBuf> = p.dirs.iter().cloned().chain([p.exports(false), p.exports(true)]).collect();
        if mine.iter().any(|d| q.starts_with(d)) {
            return Err(format!("« {} » est déjà chez {}", label(&q), p.name));
        }
        if mine.iter().any(|d| d.starts_with(&q)) {
            return Err(format!("« {} » contient le dossier de {} : choisissez plutôt le dossier des photos à ranger", label(&q), p.name));
        }
        if q.file_name().is_some_and(|n| n.to_string_lossy() == projects::FILE) {
            continue;
        }
        if !list.contains(&q) {
            list.push(q);
        }
    }
    // Un fichier ou dossier déjà compris dans un autre dossier choisi ne compte qu'une fois.
    let all = list.clone();
    list.retain(|q| !all.iter().any(|o| o != q && q.starts_with(o)));
    if list.is_empty() {
        return Err("choisissez un dossier ou des photos à ranger".into());
    }
    let mut s = Sources { nodes: Vec::new(), fiches: Vec::new(), apart: Vec::new(), failed: Vec::new() };
    let mut files: BTreeMap<PathBuf, Vec<String>> = BTreeMap::new();
    for q in &list {
        if !q.is_dir() {
            files.entry(q.parent().map(Path::to_path_buf).unwrap_or_default()).or_default().push(label(q));
            continue;
        }
        let mut fiches = Vec::new();
        let n = read(q, false, &mut fiches, &mut s.failed);
        fiches.retain(|d| !shoots::misplaced_quick(d));
        let ids: Vec<projects::Project> = fiches.iter().filter_map(|d| projects::load(d)).collect();
        let mut names: BTreeMap<String, String> = BTreeMap::new();
        for x in ids {
            names.insert(if x.id.is_empty() { x.name.clone() } else { x.id }, x.name);
        }
        if names.len() > 1 {
            let l: Vec<String> = names.into_values().collect();
            let more = if l.len() > 4 { "…" } else { "" };
            return Err(format!("« {} » contient plusieurs projets ({}{more}). Choisissez seulement ce qui est à {}", label(q), l[..l.len().min(4)].join(", "), p.name));
        }
        s.fiches.extend(fiches);
        let out = under_exports(q) || holds_exports(&n);
        s.nodes.push((n, out, true));
    }
    for (dir, names) in files {
        let n = picked_files(&dir, &names, &mut s.failed);
        let out = is_exports(&label(&dir)) || under_exports(&dir);
        s.nodes.push((n, out, false));
    }
    for d in &s.fiches {
        let e = projects::export_dir(d);
        let known = [p.exports(false), p.exports(true)].iter().any(|x| x.starts_with(&e) || e.starts_with(x));
        if known || s.apart.contains(&e) || list.iter().any(|q| e.starts_with(q) || q.starts_with(&e)) || !e.is_dir() || !diskorg::has_files(&e) {
            continue;
        }
        let n = read(&e, false, &mut Vec::new(), &mut s.failed);
        s.nodes.push((n, true, false));
        s.apart.push(e);
    }
    // Une galerie en ligne retrouve ses photos par leur place dans le projet.
    for d in &s.fiches {
        if let Some(x) = projects::load(d).filter(|x| x.gallery.as_ref().is_some_and(|g| !g.id.is_empty() && g.applied_at.is_none())) {
            return Err(format!("« {} » a une sélection en ligne en attente chez le client. Récupérez-la d'abord (onglet Projets), puis recommencez", x.name));
        }
    }
    // Une fiche ne garde qu'une sélection et qu'un album : l'autre disparaîtrait de l'application.
    for (i, d) in s.fiches.iter().enumerate() {
        for o in p.dirs.iter().chain(&s.fiches[..i]) {
            let (Some(x), Some(y)) = (projects::load(d), projects::load(o)) else { continue };
            let what = if is_online(&x.gallery) && is_online(&y.gallery) {
                "une sélection"
            } else if is_online(&x.album) && is_online(&y.album) {
                "un album"
            } else {
                continue;
            };
            return Err(format!("« {} » et « {} » ont chacun {what} en ligne, et un projet ne peut pas en avoir deux. Supprimez d'abord l'un des deux en ligne (onglet Projets), puis recommencez", label(d), label(o)));
        }
    }
    Ok(s)
}

fn is_online(g: &Option<crate::online::Gallery>) -> bool {
    g.as_ref().is_some_and(|g| !g.id.is_empty())
}

/// Galerie ou album du dossier `d`, passé au client `to` : chaque photo est retrouvée à sa nouvelle place.
fn moved_online(mut g: crate::online::Gallery, d: &Path, to: &Path, moves: &[(String, String)]) -> crate::online::Gallery {
    let went: HashMap<&Path, &Path> = moves.iter().map(|(a, b)| (Path::new(a), Path::new(b))).collect();
    for v in g.files.values_mut() {
        let old = d.join(&*v);
        // Le fichier lui-même, ou un dossier parti en entier (session Capture One).
        let new = old.ancestors().find_map(|a| went.get(a).map(|b| if a == old { b.to_path_buf() } else { b.join(old.strip_prefix(a).unwrap_or(a)) })).unwrap_or(old.clone());
        *v = new.strip_prefix(to).map(|r| r.to_string_lossy().replace('\\', "/")).unwrap_or_else(|_| text(&new));
    }
    g
}

fn plan(p: &Place, s: &Sources, copy: bool, exact: bool, keep: [bool; 7]) -> Plan {
    let l = &p.layout;
    let mut pl = Plan {
        base: [
            l.media_dir(&p.dirs[0], false),
            l.media_dir(&p.dirs[1], true),
            p.work_dir(false, captureone::is_selection, "02_SELECTION"),
            p.work_dir(true, is_assets, if l.raw_in_root { "03_ASSETS" } else { "ASSETS" }),
            p.work_dir(true, is_montage, "02_MONTAGE"),
            p.exports(false),
            p.exports(true),
        ],
        client: p.name.clone(),
        copy,
        exact,
        ..Default::default()
    };
    let editing = |n: &Node| {
        let lib = n.sealed && ["fcpbundle", "imovielibrary", "dvr"].contains(&ext_of(&n.name).as_str());
        n.videos > 0 || lib || n.files.iter().any(|f| EDIT_EXT.contains(&ext_of(&f.name).as_str()))
    };
    pl.has_video = s.nodes.iter().any(|(n, _, _)| any_node(n, &editing)) || projects::load(&p.dirs[1]).is_some();
    let here = Path::new("");
    for (n, out, whole) in &s.nodes {
        let dom = n.videos > n.photos() || (n.media() == 0 && pl.has_video && projects::load(&p.dirs[0]).is_none());
        let zone = if *out { Zone::Out } else { Zone::Normal };
        if *whole {
            pl.prefix = pl.sub_name(&n.name);
            pl.keep_name = keep;
            // « 04_LIVRAISON » ou « Sélection » choisi seul : son nom est déjà dans la destination.
            if plain_exports(&n.name) || captureone::is_selection(&n.name) {
                pl.prefix = PathBuf::new();
            }
            pl.dispatch(n, here, here, zone, dom, true);
        } else {
            pl.keep_name = [false; 7];
            pl.walk(n, here, here, zone, dom);
        }
    }
    pl
}

/// Choisit où garder le nom du dossier d'origine, puis prépare tout le rangement.
fn best_plan(p: &Place, s: &Sources, copy: bool, exact: bool) -> Plan {
    let many = s.nodes.iter().filter(|n| n.2).count() > 1;
    // Sélection, montage et assets restent à plat : Capture One ouvre 02_SELECTION directement.
    let areas = |f: &dyn Fn(Area) -> bool| std::array::from_fn(|i| [Area::Photo, Area::Video, Area::PhotoOut, Area::VideoOut].into_iter().any(|a| a as usize == i && f(a)));
    let flat = plan(p, s, copy, exact, areas(&|_| many));
    // Client déjà rempli, sauf si ce sont ces mêmes fichiers (copie reprise après une coupure).
    let full = areas(&|a| filled(&flat.base[a as usize]));
    if many || flat.left > 0 || !full.contains(&true) { flat } else { plan(p, s, copy, exact, full) }
}

/// Dossiers du client qui servent : [photo, vidéo]. Seulement des retouches pour un client pas encore
/// créé : il doit quand même exister, pour qu'on les retrouve.
fn sides(p: &Place, pl: &Plan) -> [bool; 2] {
    let used = |a: &[Area]| a.iter().any(|a| pl.used[*a as usize]);
    let s = [used(&[Area::Photo, Area::Selection]), used(&[Area::Video, Area::Assets, Area::Montage])];
    if s == [false, false] && !pl.items.is_empty() && p.dirs.iter().all(|d| projects::load(d).is_none()) {
        let photo = used(&[Area::PhotoOut]);
        return [photo, !photo];
    }
    s
}

fn report(p: &Place, pl: &Plan, copy: bool) -> AssignReport {
    let used = |a: &[Area]| a.iter().any(|a| pl.used[*a as usize]);
    let on = sides(p, pl);
    let dir = |video: bool| (on[video as usize] || projects::load(&p.dirs[video as usize]).is_some()).then(|| text(&p.dirs[video as usize]));
    AssignReport {
        copy,
        photo_dir: dir(false),
        video_dir: dir(true),
        photo_exports: used(&[Area::PhotoOut]).then(|| text(&p.exports(false))),
        video_exports: used(&[Area::VideoOut]).then(|| text(&p.exports(true))),
        ..Default::default()
    }
}

/// Copie ou déplacement ? Un seul des deux à la fois, pour qu'« Annuler » veuille dire quelque chose.
fn wants_copy(p: &Place, req: &ClientReq) -> Result<bool, String> {
    let same: Vec<bool> = req.paths.iter().map(|q| same_disk(Path::new(q.trim()), &p.root)).collect();
    if same.contains(&true) && same.contains(&false) {
        return Err("ces dossiers sont sur des disques différents : rangez-les en deux fois".into());
    }
    Ok(same.contains(&false))
}

/// Ce que ferait `assign`, sans toucher à rien.
pub fn preview(req: &ClientReq) -> Result<AssignReport, String> {
    let p = place(req)?;
    let s = sources(&p, &req.paths)?;
    preview_with(&p, s, wants_copy(&p, req)?)
}

fn preview_with(p: &Place, s: Sources, copy: bool) -> Result<AssignReport, String> {
    let pl = best_plan(p, &s, copy, false);
    let mut r = report(p, &pl, copy);
    for it in &pl.items {
        r.photos += it.n[0];
        r.videos += it.n[1];
        r.retouched += it.n[2];
        r.others += it.n[3];
        r.bytes += it.bytes;
    }
    r.failed = s.failed;
    r.failed.extend(pl.notes);
    if copy {
        r.failed.extend(fsops::room(&p.root, r.bytes).err().map(|e| ("Place sur le disque".into(), e)));
    }
    Ok(r)
}

/// Range des dossiers ou des fichiers chez un client : « ça, c'est Stella ».
pub fn assign(app: Option<&AppHandle>, req: &ClientReq) -> Result<AssignReport, String> {
    let p = place(req)?;
    let s = sources(&p, &req.paths)?;
    let copy = wants_copy(&p, req)?;
    let _busy = if copy { None } else { Some(diskorg::busy_guard(&p.root)?) };
    assign_with(app, &p, s, copy)
}

fn assign_with(app: Option<&AppHandle>, p: &Place, s: Sources, copy: bool) -> Result<AssignReport, String> {
    let mut pl = best_plan(p, &s, copy, true);
    if copy {
        fsops::room(&p.root, pl.items.iter().map(|i| i.bytes).sum())?;
    }
    let [photo, video] = sides(p, &pl);
    let mut r = report(p, &pl, copy);
    let mut trace = Trace::default();
    for (v, on) in [(false, photo), (true, video)] {
        if on {
            trace.will_make(&p.dirs[v as usize]);
            p.ensure(v)?;
        }
    }
    for it in &pl.items {
        trace.will_make(it.dst.parent().unwrap_or(&it.dst));
    }
    r.failed = s.failed;
    r.failed.append(&mut pl.notes);
    let (n, bytes) = pl.run(app, &mut r.moves, &mut r.failed);
    [r.photos, r.videos, r.retouched, r.others] = n;
    r.bytes = bytes;
    if !copy && pl.left > 0 {
        let n = pl.left;
        r.failed.push((if n > 1 { format!("{n} fichiers en double") } else { "1 fichier en double".into() }, format!("déjà chez {} à l'identique : laissés à leur place", p.name)));
    }
    if !r.moves.is_empty() {
        set_sheets_aside(p, &s.fiches, video && !photo, &mut r.moves, &mut trace);
        for (n, _, whole) in &s.nodes {
            if *whole || s.apart.contains(&n.path) {
                trace.gone.extend(tree(&n.path));
                remove_if_empty(&n.path);
            }
        }
        trace.gone.retain(|d| !d.exists());
        trace.first = r.moves[0].clone();
        TRACES.lock().unwrap_or_else(|e| e.into_inner()).push(trace);
    }
    for d in p.dirs.iter().filter(|d| projects::load(d).is_some()) {
        projects::touch(d);
    }
    Ok(r)
}

/// Ce qu'un rangement chez un client a créé ou retiré en plus des fichiers déplacés, pour que
/// « Annuler » remette aussi les dossiers et les notes. Gardé tant que l'application est ouverte.
#[derive(Default)]
struct Trace {
    /// Premier déplacement : reconnaît le rangement annulé.
    first: (String, String),
    /// Dossiers créés, du plus haut au plus bas.
    made: Vec<PathBuf>,
    /// Dossiers vides retirés, du plus haut au plus bas.
    gone: Vec<PathBuf>,
    /// Fiche du client avant et après la reprise des notes.
    notes: Vec<(PathBuf, projects::Project, projects::Project)>,
}

static TRACES: Mutex<Vec<Trace>> = Mutex::new(Vec::new());

impl Trace {
    fn will_make(&mut self, dir: &Path) {
        let mut new: Vec<PathBuf> = dir.ancestors().take_while(|a| !a.exists() && !self.made.iter().any(|m| m == a)).map(Path::to_path_buf).collect();
        new.reverse();
        self.made.append(&mut new);
    }
}

/// Un dossier et ses sous-dossiers, du plus haut au plus bas.
fn tree(dir: &Path) -> Vec<PathBuf> {
    let mut out = if dir.is_dir() { vec![dir.to_path_buf()] } else { Vec::new() };
    let mut i = 0;
    while i < out.len() {
        let kids = shoots::subdirs(&out[i]);
        out.extend(kids);
        i += 1;
    }
    out
}

/// Suite de `fsops::undo_moves` : si c'était un rangement chez un client, on retire les dossiers qu'il
/// avait créés (vides, fiche jamais utilisée) et on remet ceux qu'il avait retirés.
pub(crate) fn undone(moves: &[(String, String)]) {
    let mut all = TRACES.lock().unwrap_or_else(|e| e.into_inner());
    let Some(i) = all.iter().rposition(|t| moves.first() == Some(&t.first)) else { return };
    // Un fichier n'a pas pu revenir : on ne touche plus à rien.
    if moves.iter().any(|(_, to)| Path::new(to).exists()) {
        return;
    }
    let t = all.remove(i);
    for d in &t.gone {
        let _ = fs::create_dir_all(d);
    }
    for (dir, before, after) in t.notes {
        let Some(mut p) = projects::load(&dir) else { continue };
        if p.notes == after.notes { p.notes = before.notes }
        if p.assignee == after.assignee { p.assignee = before.assignee }
        if p.deliver_count == after.deliver_count { p.deliver_count = before.deliver_count }
        // Changée depuis (nouvelles remarques…) : on la laisse.
        let same = |a: &Option<crate::online::Gallery>, b: &Option<crate::online::Gallery>| serde_json::to_value(a).ok() == serde_json::to_value(b).ok();
        if same(&p.gallery, &after.gallery) { p.gallery = before.gallery }
        if same(&p.album, &after.album) { p.album = before.album }
        let _ = projects::save(&dir, &p);
    }
    for d in t.made.iter().rev() {
        // `remove_dir` seul retirerait un dossier vide : la fiche neuve part avant, si elle est seule.
        let blank = |p: &projects::Project| p.status == "tri" && p.notes.is_empty() && p.assignee.is_empty() && p.gallery.is_none() && p.album.is_none() && p.archived_at.is_none() && p.deliver_count.is_none();
        let alone = fs::read_dir(d).is_ok_and(|rd| rd.flatten().all(|e| {
            let n = e.file_name().to_string_lossy().into_owned();
            n == projects::FILE || junk(&n) || (e.path().is_dir() && !diskorg::has_files(&e.path()))
        }));
        if alone && projects::load(d).is_some_and(|p| blank(&p)) {
            let _ = fs::remove_file(d.join(projects::FILE));
        }
        remove_if_empty(d);
    }
}

/// Le dossier d'origine était suivi comme un projet : sa fiche (« .planche.json.ancien ») part avec les
/// fichiers, et ses notes passent au client s'il n'en a pas.
fn set_sheets_aside(p: &Place, fiches: &[PathBuf], video: bool, moves: &mut Vec<(String, String)>, trace: &mut Trace) {
    let to = &p.dirs[video as usize];
    for d in fiches {
        // Dossier parti en entier (session Capture One) : la fiche est maintenant dedans.
        let now = moves.iter().rev().find_map(|(a, b)| d.strip_prefix(a).ok().map(|r| Path::new(b).join(r)));
        let from = now.as_deref().unwrap_or(d).join(projects::FILE);
        // Il reste des photos dans ce dossier : il garde sa fiche.
        if !from.exists() || !to.is_dir() || (now.is_none() && shoots::has_media(d, 6)) {
            continue;
        }
        if let (Some(old), Some(mut new)) = (from.parent().and_then(projects::load), projects::load(to)) {
            let before = new.clone();
            if new.notes.trim().is_empty() { new.notes = old.notes }
            if new.assignee.trim().is_empty() { new.assignee = old.assignee }
            new.deliver_count = new.deliver_count.or(old.deliver_count);
            // Lien, choix et remarques du client restent dans l'application.
            for (was, now) in [(old.gallery, &mut new.gallery), (old.album, &mut new.album)] {
                if is_online(&was) && !is_online(now) {
                    *now = was.map(|g| moved_online(g, d, to, moves));
                }
            }
            let _ = projects::save(to, &new);
            trace.notes.push((to.clone(), before, new));
        }
        let dst = fsops::unique(to.join(format!("{}.ancien", projects::FILE)));
        if fsops::move_one(&from, &dst).is_ok() {
            moves.push((text(&from), text(&dst)));
        }
    }
}

/// Retire un dossier vidé, sous-dossiers compris, seulement s'il ne reste que des fichiers système
/// (.DS_Store…). `remove_dir` refuse un dossier qui contient encore quelque chose.
fn remove_if_empty(dir: &Path) {
    if fs::symlink_metadata(dir).map(|m| !m.is_dir()).unwrap_or(true) || diskorg::has_files(dir) {
        return;
    }
    fn down(d: &Path) {
        for e in fs::read_dir(d).into_iter().flatten().flatten() {
            match e.file_type() {
                Ok(t) if t.is_dir() => down(&e.path()),
                Ok(t) if t.is_file() && diskorg::junk(&e.file_name().to_string_lossy()) => { let _ = fs::remove_file(e.path()); }
                _ => {}
            }
        }
        let _ = fs::remove_dir(d);
    }
    down(dir);
}

// ---------- retouches restées dans un dossier ----------

/// Dossiers à part de ce disque (PHOTOS RETOUCHEES, VIDEOS EXPORTEES).
pub(crate) fn exports_places(dir: &Path) -> Vec<PathBuf> {
    drives::drive_root_of(dir)
        .and_then(|r| drives::read_config(&r).map(|c| vec![r.join(&c.layout.photo_exports), r.join(&c.layout.video_exports)]))
        .unwrap_or_default()
}

/// Des retouches ou des films finis encore dans un dossier à supprimer.
struct Left {
    /// Dossier où ils sont.
    at: PathBuf,
    /// (chemin, chemin dans ce dossier, photo ou vidéo ?)
    files: Vec<(PathBuf, PathBuf, bool)>,
}

/// Les prises de vue d'une séance, pour reconnaître ce que l'appareil a enregistré de ce qui a été
/// exporté plus tard.
#[derive(Default)]
struct Shoot {
    raws: HashMap<String, Vec<PathBuf>>,
    /// Début des noms (« dsc_ ») : une autre photo du même appareil.
    starts: HashSet<String>,
    /// Vidéos nommées par la caméra : la séance a ses rushes.
    rushes: HashMap<String, PathBuf>,
    /// Début des noms de vidéos en série (« yao_ » : Yao_001 à Yao_200) : des rushes renommés.
    series: HashMap<String, usize>,
}

/// Où couper « dsc_0001-nb » pour retrouver la prise de vue, du plus long au plus court.
fn cuts(low: &str) -> impl Iterator<Item = usize> + '_ {
    low.char_indices().filter(|(i, c)| *i > 0 && !c.is_alphanumeric()).map(|(i, _)| i).rev()
}

fn name_start(stem: &str) -> &str {
    stem.trim_end_matches(|c: char| c.is_ascii_digit())
}

impl Shoot {
    fn of(n: &Node) -> Shoot {
        let mut r = Shoot::default();
        let mut stack = vec![n];
        while let Some(d) = stack.pop() {
            for f in &d.files {
                let st = stem_of(&f.name).to_lowercase();
                match f.kind {
                    Some("raw") => {
                        r.starts.insert(name_start(&st).to_string());
                        r.raws.entry(st).or_default().push(d.path.join(&f.name));
                    }
                    Some("video") => {
                        if camera_stem(stem_of(&f.name)) {
                            r.rushes.insert(st.clone(), d.path.join(&f.name));
                        }
                        if name_start(&st).len() < st.len() {
                            *r.series.entry(name_start(&st).to_string()).or_default() += 1;
                        }
                    }
                    _ => {}
                }
            }
            stack.extend(d.dirs.iter());
        }
        r
    }

    /// Le RAW de cette photo, et ce que son nom a en plus (« -NB » pour DSC_0001-NB).
    fn raw_of(&self, low: &str) -> Option<(&Vec<PathBuf>, String)> {
        std::iter::once(low.len()).chain(cuts(low)).find_map(|i| self.raws.get(&low[..i]).map(|r| (r, low[i..].to_string())))
    }

    /// Ce JPEG, posé dans une séance qui a des RAW, a-t-il été exporté ? Celui de l'appareil porte le
    /// nom d'un RAW et la même heure, à quelques minutes près.
    fn exported(&self, p: &Path, stem: &str) -> bool {
        let low = stem.to_lowercase();
        if self.raws.is_empty() {
            return false;
        }
        if let Some((raws, more)) = self.raw_of(&low) {
            // « DSC_1-NB » : personne d'autre qu'un logiciel ne l'a nommé. « DSC_1-1 », « DSC_1 (2) » :
            // peut-être seulement renommé pour ne rien écraser, c'est l'heure qui le dit.
            let named = more.chars().any(char::is_alphabetic);
            return named || !raws.iter().any(|r| same_shot(p, r));
        }
        !received(&low) && !scan_name(stem) && !camera_stem(stem) && !self.starts.contains(name_start(&low))
    }

    /// Cette vidéo, dans une séance qui a ses rushes, est-elle un film fini ? Oui sans nom de caméra, ou
    /// « C0001_1 » fait au moins un jour après le rush C0001.
    fn film(&self, p: &Path, stem: &str) -> bool {
        let low = stem.to_lowercase();
        if camera_stem(stem) {
            return cuts(&low).find_map(|i| self.rushes.get(&low[..i])).is_some_and(|r| mtime(p) > mtime(r) + 24 * 3_600_000);
        }
        !self.rushes.is_empty() && !received(&low) && self.series.get(name_start(&low)).is_none_or(|n| *n < 5 || name_start(&low).len() == low.len())
    }
}

/// Capture d'écran, modèle de pose reçu par WhatsApp : pas une retouche.
fn received(low: &str) -> bool {
    ["whatsapp", "screenshot", "screen recording", "enregistrement", "capture", "mood", "inspi", "reference"].iter().any(|k| low.contains(k))
}

/// Nom donné par un appareil : DSC_0001, _DSC0001, IMG_20261212_101010, C0001, 5A3A1234. Pas un nom
/// choisi, même tout en capitales avec un chiffre : LAPKA_001, STELLA_V2, DSC_0001_OK.
fn camera_stem(stem: &str) -> bool {
    const MARKS: &[&str] = &["DSC", "DSCF", "DSCN", "CSC", "IMG", "MG", "CIMG", "PICT", "SAM", "KIC", "PXL", "WP", "MVI", "MOV", "VID", "DJI", "GOPR", "GP", "GH", "GX", "GL", "GS", "CLIP", "NINJV", "PANA", "PRO"];
    // « DSC_0001 (2) » : renommé pour ne rien écraser.
    let st = stem.rsplit_once(" (").filter(|(_, r)| r.trim_end_matches(')').chars().all(|c| c.is_ascii_digit())).map(|x| x.0).unwrap_or(stem);
    let number = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit());
    let all = |s: &str| s.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit());
    if !st.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_' || c == '-') || !st.chars().any(|c| c.is_ascii_digit()) {
        return false;
    }
    let parts: Vec<&str> = st.split(['_', '-']).filter(|p| !p.is_empty()).collect();
    let first = parts[0];
    let mark = first.trim_end_matches(|c: char| c.is_ascii_digit());
    // Fin du nom : « 0001 », « 101010 », « D », « E1234 », « BURST001 ».
    // « V2 » est une version, faite par quelqu'un.
    let version = |p: &str| p.len() < 4 && p.strip_prefix('V').is_some_and(number);
    let tail = parts[1..].iter().all(|p| number(p) || p.len() == 1 || (!version(p) && number(p.trim_start_matches(|c: char| c.is_ascii_uppercase()))));
    // Huit caractères, quatre chiffres à la fin : 5A3A1234, P1000001, GX010001.
    let dcf = st.len() == 8 && number(&st[4..]) && (first.len() < 8 || first[..4].chars().any(|c| c.is_ascii_digit()));
    let dcf = dcf && (parts.len() == 1 || st.starts_with('_'));
    // Caméras de cinéma : A001C001_261212_R1AB, A001_12121010_C001.
    let b = first.as_bytes();
    let reel = b.len() >= 4 && b[0].is_ascii_uppercase() && number(&first[1..4]) && parts.iter().all(|p| all(p)) && (b.len() == 4 && parts.len() > 2 || b.len() >= 8 && b[4] == b'C');
    // C0001, L1000001, _DSC0001, DSC_0001.
    let known = MARKS.contains(&mark) || (mark.len() == 1 && first.len() > 3);
    (number(&parts.concat()) && st.chars().filter(char::is_ascii_digit).count() > 3) || dcf || reel || (known && tail)
}

/// « Film », « Teaser », « Aftermovie » : les vidéos dedans sont finies, sauf celles d'une caméra.
fn is_film(name: &str) -> bool {
    words(name).iter().any(|w| ["film", "films", "teaser", "teasers", "trailer", "trailers", "reel", "reels", "aftermovie"].contains(&w.as_str()))
}

/// Retouches et exports restés dans `dir` (ou `dir` lui-même) : dossiers de retouches entiers, et
/// fichiers finis posés au milieu des photos brutes. `dir` va peut-être être supprimé sans qu'on
/// le regarde : dans le doute, on prévient.
fn leftovers(dir: &Path) -> Result<Vec<Left>, String> {
    if !dir.is_dir() {
        return Err("dossier introuvable".into());
    }
    let places = exports_places(dir);
    let finished = |d: &Path| [drives::JPEG, drives::TIF, "EXPORTS"].contains(&label(d).as_str()) && d.parent().is_some_and(shoots::numbered);
    if places.iter().any(|x| dir.starts_with(x)) || dir.ancestors().any(finished) {
        return Ok(Vec::new());
    }
    let load = |d: &Path| -> Result<(Node, HashSet<PathBuf>), String> {
        let (mut fiches, mut failed) = (Vec::new(), Vec::new());
        let n = read(d, false, &mut fiches, &mut failed);
        // Un dossier illisible cache peut-être des retouches : on ne dit pas que tout va bien.
        match failed.iter().find(|f| Path::new(&f.0).is_absolute()) {
            Some((p, e)) => Err(format!("« {} » : {e}", label(Path::new(p)))),
            None => Ok((n, fiches.into_iter().collect())),
        }
    };
    let (top, fiches) = load(dir)?;
    // Un sous-dossier d'un projet (Awa/JPG) : les RAW sont à côté.
    let around = match projects::find_root(dir).filter(|r| r != dir && !is_disk(r)) {
        Some(r) => Some(Rc::new(Shoot::of(&load(&r)?.0))),
        None => None,
    };
    let mut out = Vec::new();
    // (dossier, prises de vue de sa séance, dans un montage ?)
    let mut stack = vec![(&top, around, false)];
    while let Some((n, mut shoot, mut montage)) = stack.pop() {
        let core = drives::work_core(&n.name);
        // Copies de travail et petites images de l'application (ENVOI_SELECTION) : rien à garder.
        let small = core.contains("envoi") && core.contains("select");
        if n.sealed || n.media() == 0 || places.contains(&n.path) || small || ["proxy", "proxies", "mediacache", "autosave"].iter().any(|k| core.contains(k)) {
            continue;
        }
        if finished(&n.path) {
            out.push(Left { at: n.path.clone(), files: files_of(n) });
            continue;
        }
        let whole = holds_exports(n);
        if !is_disk(&n.path) && (whole || (is_exports(&n.name) && !(vague_exports(&n.name) && only_rushes(n)))) {
            // Un RAW n'est jamais une retouche : il reste, avec ses réglages. « Livraison Awa » avec
            // autant de RAW que de JPEG : seuls les JPEG comptent.
            let pairs = keeps_pairs(&n.path);
            let all = files_of(n);
            // Nom sans extension (« DSC_1 » pour DSC_1.NEF.cos).
            let name = |p: &Path| { let n = label(p).to_lowercase(); stem_of(stem_of(&n)).to_string() };
            let raws: HashMap<PathBuf, PathBuf> = all.iter().filter(|(p, ..)| is_raw(p)).map(|(p, ..)| (p.with_file_name(name(p)), p.clone())).collect();
            let raw_names: HashSet<String> = raws.values().map(|p| name(p)).collect();
            let files: Vec<_> = all.into_iter().filter(|(p, _, media)| match media {
                true => !is_raw(p) && !(pairs && raws.get(&p.with_file_name(name(p))).is_some_and(|r| same_shot(p, r))),
                false => whole && !raw_names.contains(&name(p)),
            }).collect();
            if files.iter().any(|f| f.2) {
                out.push(Left { at: n.path.clone(), files });
            }
            if whole || n.raws < n.media() {
                continue;
            }
        }
        let shot_here = n.files.iter().any(|f| f.kind == Some("raw") || (f.kind == Some("video") && camera_stem(stem_of(&f.name))));
        if (n.raws > 0 || n.videos > 0) && (fiches.contains(&n.path) || (shoot.is_none() && (shot_here || matches!(shoots::role(&n.path), shoots::Role::Shoot)))) {
            shoot = Some(Rc::new(Shoot::of(n)));
        }
        let own = is_montage(&n.name);
        montage |= own;
        let assets = is_assets(&n.name) || ASSET_DIRS.contains(&core.as_str());
        let done = |f: &FileE| {
            let st = stem_of(&f.name);
            match f.kind {
                Some("video") => !assets && (done_stem(st) || (!camera_stem(st) && (own || is_film(&n.name) || is_film(st))) || shoot.as_ref().is_some_and(|s| s.film(&n.path.join(&f.name), st))),
                // Logos et titres d'un montage : pas des retouches.
                Some("image" | "psd") if assets || (montage && shoot.as_ref().is_none_or(|s| s.raws.is_empty())) => false,
                Some("image") if is_tiff(&f.name) => finished_tiff(n, st, &|x| shoot.as_ref().is_some_and(|s| s.raw_of(&x.to_lowercase()).is_some())),
                Some("image" | "psd") => is_done(n, f) || shoot.as_ref().is_some_and(|s| f.kind == Some("image") && s.exported(&n.path.join(&f.name), st)),
                _ => false,
            }
        };
        let files: Vec<_> = n.files.iter().filter(|f| done(f)).map(|f| (n.path.join(&f.name), PathBuf::from(&f.name), true)).collect();
        if !files.is_empty() {
            out.push(Left { at: n.path.clone(), files });
        }
        stack.extend(n.dirs.iter().map(|d| (d, shoot.clone(), montage)));
    }
    out.sort_by(|a, b| a.at.cmp(&b.at));
    Ok(out)
}

fn is_raw(p: &Path) -> bool {
    scan::kind_of(&ext_of(&label(p))) == Some("raw")
}

/// Dossier de travail : son nom ne dit rien des retouches qu'on y trouve.
pub(crate) fn work_name(name: &str) -> bool {
    says_nothing(name) || is_c1(name) || captureone::is_selection(name) || is_montage(name)
}

/// Place à l'abri d'un dossier de retouches trouvé dans `dir` : le dossier à part de SON projet,
/// toujours hors de `dir`, que le photographe s'apprête peut-être à supprimer.
fn shelter(e: &Path, dir: &Path) -> PathBuf {
    let up = e.parent().unwrap_or(e);
    let outside = dir.parent().unwrap_or(dir);
    // Disque pas enregistré : « PHOTOS RETOUCHEES » posé à côté des projets monte d'un cran.
    let l = Layout::default();
    if e != dir && [&l.photo_exports, &l.video_exports].iter().any(|n| shoots::fold(n) == shoots::fold(&label(e))) {
        return outside.join(label(e));
    }
    let project = projects::find_root(e)
        // Pas suivi : la séance la plus haute dans le dossier choisi (Stella, pas Stella/DOT).
        .or_else(|| up.ancestors().take_while(|a| a.starts_with(dir)).filter(|a| matches!(shoots::role(a), shoots::Role::Shoot)).last().map(Path::to_path_buf))
        .unwrap_or_else(|| if e == dir { e.to_path_buf() } else { up.to_path_buf() });
    let mut to = projects::export_dir(&project);
    if shoots::numbered(&project) && to.starts_with(dir) {
        // Awa/PHOTOS/Shooting 1 supprimé en entier : « Awa/PHOTOS/Retouches - Shooting 1/JPEG ».
        let rel: Vec<String> = project.strip_prefix(outside).unwrap_or(&project).iter().map(|c| c.to_string_lossy().into_owned()).collect();
        let kept = outside.join(format!("Retouches - {}", rel.join(" - ")));
        return if [drives::JPEG, drives::TIF].contains(&label(e).as_str()) { kept.join(label(e)) } else { kept };
    }
    if to.starts_with(dir) {
        to = to.parent().and_then(Path::file_name).map(|n| outside.join(n)).unwrap_or_else(|| outside.join(&l.photo_exports)).join(label(&project));
    }
    // Ce qui distingue ce dossier dans le projet : « DOT », « Livraison HD ».
    for c in up.strip_prefix(&project).into_iter().flat_map(|r| r.components()) {
        let n = c.as_os_str().to_string_lossy();
        if !work_name(&n) {
            to = to.join(n.as_ref());
        }
    }
    if e != project && !plain_exports(&label(e)) && !work_name(&label(e)) {
        to = to.join(label(e));
    }
    to
}

/// « JPEG » d'un shooting rangé par nom : ses TIFF et ses PSD vont dans « TIF », juste à côté.
fn finished_in(to: &Path, file: &Path) -> PathBuf {
    let n = label(file);
    let tif = is_tiff(&n) || scan::kind_of(&ext_of(&n)) == Some("psd");
    match to.ancestors().find(|a| label(a) == drives::JPEG && a.parent().is_some_and(shoots::numbered)) {
        Some(j) if tif => j.with_file_name(drives::TIF).join(to.strip_prefix(j).unwrap_or(Path::new(""))),
        _ => to.to_path_buf(),
    }
}

/// Fichiers finis, d'après leur nom, posés directement dans ce dossier (sans lire ses sous-dossiers).
pub(crate) fn finished_files(dir: &Path) -> std::collections::HashSet<String> {
    let mut n = Node { path: dir.to_path_buf(), name: label(dir), ..Default::default() };
    for e in fs::read_dir(dir).into_iter().flatten().flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_file())) {
        let name = e.file_name().to_string_lossy().into_owned();
        n.files.push(FileE { size: 0, kind: scan::kind_of(&ext_of(&name)).filter(|_| !name.starts_with('.')), name });
    }
    count(&mut n);
    n.files.iter().filter(|f| is_done(&n, f)).map(|f| f.name.clone()).collect()
}

/// Musique, sous-titres, projet de montage : avec le montage du film.
pub(crate) fn montage_file(name: &str) -> bool {
    let e = ext_of(name);
    ASSET_EXT.contains(&e.as_str()) || EDIT_EXT.contains(&e.as_str()) || e == "srt" || e == "vtt"
}

/// Fichiers finis posés dans un projet hors de ses dossiers de retouches (DSC_1-retouche.jpg, DSC_1.psd,
/// « Stella film final.mp4 ») : (dossier dans le projet, sa place dans le dossier à part, noms). Même
/// règle que « C'est pour un client ». Séances Capture One, projets et logos d'un montage : pas touchés.
pub(crate) fn loose_finished(dir: &Path) -> Vec<(String, String, Vec<String>)> {
    let mut fiches = Vec::new();
    let top = read(dir, false, &mut fiches, &mut Vec::new());
    let mut out = Vec::new();
    let mut stack = vec![(&top, String::new(), String::new(), false)];
    while let Some((n, inner, place, montage)) = stack.pop() {
        if n.sealed || n.session || n.media() == 0 {
            continue;
        }
        let mut files: Vec<String> = n.files.iter().filter(|f| (!montage || f.kind == Some("video")) && is_done(n, f)).map(|f| f.name.clone()).collect();
        if !files.is_empty() {
            files.sort();
            out.push((inner.clone(), place.clone(), files));
        }
        for d in &n.dirs {
            let f = shoots::fold(&d.name);
            let small = f.contains("envoi") && f.contains("select");
            if is_c1(&d.name) || small || is_assets(&d.name) || ASSET_DIRS.contains(&drives::work_core(&d.name).as_str()) || fiches.contains(&d.path) || is_exports(&d.name) && !(vague_exports(&d.name) && only_rushes(d)) || holds_exports(d) {
                continue;
            }
            let join = |a: &str| if a.is_empty() { d.name.clone() } else { format!("{a}/{}", d.name) };
            stack.push((d, join(&inner), if work_name(&d.name) { place.clone() } else { join(&place) }, montage || is_montage(&d.name)));
        }
    }
    out.sort();
    out
}

/// Fichiers d'un dossier de retouches : (chemin, chemin dans le dossier, photo ou vidéo ?).
fn files_of(n: &Node) -> Vec<(PathBuf, PathBuf, bool)> {
    let mut out = Vec::new();
    let mut stack = vec![n];
    while let Some(d) = stack.pop() {
        let rel = |p: &Path| p.strip_prefix(&n.path).map(Path::to_path_buf).unwrap_or_default();
        if d.sealed {
            out.extend(sealed_files(&d.path).into_iter().map(|(p, _, _)| { let r = rel(&p); (p, r, false) }));
        }
        out.extend(d.files.iter().map(|f| { let p = d.path.join(&f.name); let r = rel(&p); (p, r, f.kind.is_some()) }));
        stack.extend(d.dirs.iter());
    }
    out.sort();
    out
}

/// Retouches et exports encore DANS un dossier (04_LIVRAISON, « Retouches », PSD au milieu des RAW…). Une
/// retouche déjà à l'abri, à l'identique, dans le dossier à part ne compte pas.
pub fn exports_inside(dir: &str) -> Result<Inside, String> {
    let dir = Path::new(dir);
    let mut r = Inside::default();
    for l in leftovers(dir)? {
        let to = shelter(&l.at, dir);
        let left = l.files.iter().filter(|(p, rel, media)| *media && fsops::free_slot(p, finished_in(&to, p).join(rel)).is_some()).count();
        if left > 0 {
            r.files += left;
            r.dirs.push(text(&l.at));
        }
    }
    Ok(r)
}

/// Met ces retouches à l'abri dans le dossier à part de leur projet. Rien n'est écrasé, tout
/// s'annule avec `fsops::undo_moves`.
pub fn rescue_exports(dir: &str) -> Result<Rescued, String> {
    let dir = Path::new(dir);
    drives::check_off_limits(&[dir])?;
    let mut r = Rescued::default();
    let mut dests: Vec<PathBuf> = Vec::new();
    for l in leftovers(dir)? {
        let to = shelter(&l.at, dir);
        for (p, rel, media) in l.files {
            let Some(dst) = fsops::free_slot(&p, finished_in(&to, &p).join(rel)) else { continue };
            let done = dst.parent().map(fs::create_dir_all).unwrap_or(Ok(())).and_then(|_| fsops::move_one(&p, &dst));
            match done {
                Ok(_) => {
                    r.moved += media as usize;
                    r.moves.push((text(&p), text(&dst)));
                }
                Err(e) => r.failed.push((text(&p), e.to_string())),
            }
        }
        if !dests.contains(&to) {
            dests.push(to);
        }
    }
    // Plusieurs projets : le dossier qui les contient tous.
    if let Some(first) = dests.first() {
        let common = first.ancestors().find(|a| dests.iter().all(|d| d.starts_with(a))).unwrap_or(first);
        r.dest = text(common);
    }
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    struct Disk(PathBuf);
    impl Drop for Disk {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    impl Disk {
        /// Disque enregistré, vide.
        fn new(tag: &str) -> Disk {
            let d = std::env::temp_dir().join(format!("s8-clients-{tag}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&d);
            fs::create_dir_all(&d).unwrap();
            drives::register(&d, "Baladeur", "baladeur").unwrap();
            Disk(d)
        }
        /// Le même, rangé par nom.
        fn named(tag: &str) -> Disk {
            let d = Disk::new(tag);
            drives::tests::register_named(&d.0, "baladeur");
            d
        }
        fn at(&self, rel: &str) -> PathBuf {
            rel.split('/').fold(self.0.clone(), |p, c| p.join(c))
        }
        fn put(&self, rel: &str, data: &str) {
            self.put_at(rel, data, 0);
        }
        /// Fichier daté : deux prises du même nom à des heures différentes.
        fn put_at(&self, rel: &str, data: &str, minutes: u64) {
            let p = self.at(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(&p, data).unwrap();
            let t = SystemTime::UNIX_EPOCH + Duration::from_secs(1_780_000_000 + minutes * 60);
            fs::File::options().write(true).open(&p).unwrap().set_modified(t).unwrap();
        }
        fn has(&self, rel: &str) -> bool {
            self.at(rel).is_file()
        }
        fn read(&self, rel: &str) -> String {
            fs::read_to_string(self.at(rel)).unwrap_or_else(|_| format!("absent : {rel}"))
        }
        /// Tous les fichiers (chemin -> contenu), hors fiches et réglages du disque.
        fn all(&self, under: &str) -> BTreeMap<String, String> {
            let mut out = BTreeMap::new();
            let mut stack = vec![self.at(under)];
            while let Some(d) = stack.pop() {
                for e in fs::read_dir(&d).into_iter().flatten().flatten() {
                    let n = e.file_name().to_string_lossy().into_owned();
                    if e.path().is_dir() {
                        if n != drives::MARKER_DIR { stack.push(e.path()) }
                    } else if !n.starts_with(projects::FILE) {
                        out.insert(e.path().strip_prefix(&self.0).unwrap().to_string_lossy().replace('\\', "/"), fs::read_to_string(e.path()).unwrap());
                    }
                }
            }
            out
        }
        fn req(&self, category: &str, name: &str, paths: &[&str]) -> ClientReq {
            ClientReq {
                drive: text(&self.0), category: category.into(), name: name.into(), date: "2026-12-12".into(),
                photo: false, video: false, paths: paths.iter().map(|p| text(&self.at(p))).collect(),
            }
        }
        fn stella(&self, paths: &[&str]) -> AssignReport {
            let q = self.req("mariage", "Stella", paths);
            let before = self.all("");
            let p = preview(&q).unwrap();
            assert_eq!(self.all(""), before, "l'aperçu ne touche à rien");
            assert!(p.moves.is_empty());
            let r = assign(None, &q).unwrap();
            assert_eq!((p.photos, p.videos, p.retouched, p.others, p.bytes), (r.photos, r.videos, r.retouched, r.others, r.bytes), "l'aperçu annonce ce qui est fait");
            assert_eq!((&p.photo_dir, &p.video_dir, &p.photo_exports, &p.video_exports), (&r.photo_dir, &r.video_dir, &r.photo_exports, &r.video_exports));
            // Rien de perdu : autant de contenus avant et après.
            let sorted = |m: BTreeMap<String, String>| { let mut v: Vec<String> = m.into_values().collect(); v.sort(); v };
            assert_eq!(sorted(self.all("")), sorted(before));
            r
        }
    }

    /// Supprimer un shooting rangé par nom : ses JPEG, ses TIF et ses vidéos finales sont trouvés et mis à
    /// l'abri, jamais supprimés. Ce qui est déjà à l'abri ne fait plus poser la question.
    #[test]
    fn the_finished_photos_of_a_named_shooting_are_never_lost() {
        let d = Disk::named("noms-garde");
        let s = "CLIENTS/Awa/PHOTOS/Shooting 1";
        for f in ["RAW/DSC_1.NEF", "RAW/DSC_1.JPG", "SELECTION/DSC_1.NEF", "JPEG/DSC_1.jpg", "JPEG/Instagram/DSC_1.jpg", "TIF/DSC_1.tif"] {
            d.put(&format!("{s}/{f}"), f);
        }
        d.put("CLIENTS/Awa/VIDEOS/Tournage 1/RUSHES/C0001.MP4", "rush");
        d.put("CLIENTS/Awa/VIDEOS/Tournage 1/EXPORTS/film.mp4", "film");
        let found = |rel: &str| exports_inside(&text(&d.at(rel))).unwrap().files;
        assert_eq!((found(s), found("CLIENTS/Awa/VIDEOS/Tournage 1"), found("CLIENTS/Awa"), found(&format!("{s}/RAW"))), (3, 1, 4, 0));

        let r = rescue_exports(&text(&d.at(s))).unwrap();
        assert_eq!((r.moved, r.failed.len()), (3, 0));
        for (f, t) in [("JPEG/DSC_1.jpg", "JPEG/DSC_1.jpg"), ("JPEG/Instagram/DSC_1.jpg", "JPEG/Instagram/DSC_1.jpg"), ("TIF/DSC_1.tif", "TIF/DSC_1.tif")] {
            assert_eq!(d.read(&format!("CLIENTS/Awa/PHOTOS/Retouches - Shooting 1/{f}")), t, "restées dans le dossier d'Awa");
        }
        assert!(d.has(&format!("{s}/RAW/DSC_1.NEF")) && found(s) == 0);
        // Toute la personne : les retouches sortent de son dossier, rien ne se mélange.
        let r = rescue_exports(&text(&d.at("CLIENTS/Awa"))).unwrap();
        assert_eq!((r.failed.len(), found("CLIENTS/Awa")), (0, 0), "{r:?}");
        fs::remove_dir_all(d.at("CLIENTS/Awa")).unwrap();
        let mut kept: Vec<String> = d.all("").into_values().collect();
        kept.sort();
        assert_eq!(kept, ["JPEG/DSC_1.jpg", "JPEG/Instagram/DSC_1.jpg", "TIF/DSC_1.tif", "film"]);
    }

    /// « Pas concerné » : ni sorti, ni assigné.
    #[test]
    fn what_is_marked_stays() {
        let d = Disk::named("noms-marque");
        d.put("PHOTOS RETOUCHEES - PAS CONCERNÉ/Awa/DSC_1.jpg", "x");
        let p = text(&d.at("PHOTOS RETOUCHEES - PAS CONCERNÉ/Awa"));
        let before = d.all("");
        assert!(rescue_exports(&p).is_err());
        assert!(assign(None, &d.req("client", "Awa", &["PHOTOS RETOUCHEES - PAS CONCERNÉ/Awa"])).is_err());
        assert!(crate::fsops::rename(&p, "Binta").is_err() && crate::fsops::delete_dir(&p, false).is_err());
        assert!(crate::fsops::delete_dir(&text(&d.0.join("PHOTOS RETOUCHEES - PAS CONCERNÉ")), true).is_err());
        fs::create_dir_all(d.at("ailleurs")).unwrap();
        assert!(crate::fsops::move_paths(None, &[p], &text(&d.at("ailleurs"))).is_err());
        assert_eq!(d.all(""), before);
    }

    #[test]
    fn a_client_has_a_photo_side_and_a_video_side() {
        let d = Disk::new("creer");
        let mut q = d.req("mariage", " Stella ", &[]);
        assert!(create(&q).is_err(), "ni photo ni vidéo");
        (q.photo, q.video) = (true, true);
        let r = create(&q).unwrap();
        assert_eq!(r.photo_dir.as_deref(), d.at("PHOTOS/MARIAGES/2026/Stella").to_str());
        assert_eq!(r.video_dir.as_deref(), d.at("VIDEOS/MARIAGES/2026/Stella").to_str());
        assert!(d.at("PHOTOS/MARIAGES/2026/Stella/02_SELECTION").is_dir() && !d.at("PHOTOS/MARIAGES/2026/Stella/04_LIVRAISON").exists());
        assert!(d.at("VIDEOS/MARIAGES/2026/Stella/02_MONTAGE").is_dir() && d.at("VIDEOS/MARIAGES/2026/Stella/03_ASSETS").is_dir());
        let (p, v) = (projects::load(&d.at("PHOTOS/MARIAGES/2026/Stella")).unwrap(), projects::load(&d.at("VIDEOS/MARIAGES/2026/Stella")).unwrap());
        assert_eq!((p.id.clone(), p.media.as_str(), v.media.as_str(), p.name.as_str(), p.deadline_days), (v.id.clone(), "photo", "video", "Stella", Some(30)));
        // Recréer : mêmes dossiers, fiche et notes gardées, même écrit en minuscules.
        let mut n = p.clone();
        n.notes = "important".into();
        projects::save(&d.at("PHOTOS/MARIAGES/2026/Stella"), &n).unwrap();
        q.name = "stella".into();
        assert_eq!(create(&q).unwrap(), r);
        assert_eq!(projects::load(&d.at("PHOTOS/MARIAGES/2026/Stella")).unwrap().notes, "important");
        // Une autre Stella la même année : pas mélangée, on prévient.
        q.date = "2026-06-06".into();
        assert!(create(&q).unwrap_err().contains("12 décembre 2026"));
        // Photo d'abord, vidéo plus tard : même client.
        let mut a = d.req("client", "Awa", &[]);
        a.photo = true;
        assert_eq!(create(&a).unwrap(), Dirs { photo_dir: Some(text(&d.at("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre"))), video_dir: None });
        (a.photo, a.video) = (false, true);
        create(&a).unwrap();
        let mut old = d.req("perso", "Lyne", &[]);
        old.photo = true;
        old.date = "2025-03-03".into();
        create(&old).unwrap();
        let l = list(&text(&d.0)).unwrap();
        let names: Vec<(&str, bool, bool)> = l.iter().map(|c| (c.name.as_str(), c.photo_dir.is_some(), c.video_dir.is_some())).collect();
        assert_eq!(names.len(), 3, "{l:?}");
        assert!(names.contains(&("Awa", true, true)) && names.contains(&("Stella", true, true)));
        assert_eq!(names[2], ("Lyne", true, false));
        // Refus propres.
        for (c, n, day, drive) in [("autre", "X", "2026-12-12", text(&d.0)), ("client", " ", "2026-12-12", text(&d.0)), ("client", "X", "demain", text(&d.0)), ("client", "X", "2026-12-12", text(&std::env::temp_dir())), ("client", "X", "2026-12-12", "/absent".into())] {
            let q = ClientReq { drive, category: c.into(), name: n.into(), date: day.into(), photo: true, ..Default::default() };
            assert!(create(&q).is_err(), "{q:?}");
        }
    }

    /// Le cas de tous les jours : un dossier copié à la main, tout mélangé.
    #[test]
    fn a_mixed_folder_is_sorted_and_can_be_undone() {
        let d = Disk::new("melange");
        for (f, t) in [
            ("DOT/DSC_1.NEF", "raw1"), ("DOT/DSC_1.JPG", "jpg1"), ("DOT/DSC_1.xmp", "xmp1"), ("DOT/CaptureOne/Settings153/DSC_1.NEF.cos", "cos1"),
            ("CIVIL/100NIKON/DSC_1.NEF", "raw2"), ("CIVIL/C0001.MP4", "clip1"), ("CIVIL/C0001.srt", "srt1"), ("CIVIL/C0001M01.XML", "xml1"),
            ("Musique/entree.mp3", "son"), ("titre.wav", "voix"), ("contrat.pdf", "pdf"), ("montage.prproj", "projet"),
            ("ARETOUCHER3444/DSC_7.NEF", "raw7"), ("Sélection/DSC_1.NEF", "sel1"),
            ("04_LIVRAISON/DSC_1.jpg", "ret1"), ("Retouches/Album/p1.jpg", "ret2"), ("03_EXPORT/film.mp4", "film"),
        ] {
            d.put(&format!("Bureau/copie mariage/{f}"), t);
        }
        d.put("Bureau/copie mariage/.DS_Store", "x");
        fs::remove_file(d.at("Bureau/copie mariage/.DS_Store")).unwrap();
        let before = d.all("");
        let r = d.stella(&["Bureau/copie mariage"]);
        let (p, v, e, f) = ("PHOTOS/MARIAGES/2026/Stella", "VIDEOS/MARIAGES/2026/Stella", "PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre", "VIDEOS EXPORTEES/2026/Décembre/Stella - 12 décembre");
        for (rel, t) in [
            (format!("{p}/DOT/DSC_1.NEF"), "raw1"), (format!("{p}/DOT/DSC_1.JPG"), "jpg1"), (format!("{p}/DOT/DSC_1.xmp"), "xmp1"),
            (format!("{p}/DOT/CaptureOne/Settings153/DSC_1.NEF.cos"), "cos1"), (format!("{p}/CIVIL/DSC_1.NEF"), "raw2"),
            (format!("{p}/ARETOUCHER3444/DSC_7.NEF"), "raw7"), (format!("{p}/02_SELECTION/DSC_1.NEF"), "sel1"),
            (format!("{v}/CIVIL/C0001.MP4"), "clip1"), (format!("{v}/CIVIL/C0001.srt"), "srt1"), (format!("{v}/CIVIL/C0001M01.XML"), "xml1"),
            (format!("{v}/03_ASSETS/Musique/entree.mp3"), "son"), (format!("{v}/03_ASSETS/titre.wav"), "voix"), (format!("{v}/02_MONTAGE/montage.prproj"), "projet"),
            (format!("{e}/DSC_1.jpg"), "ret1"), (format!("{e}/Album/p1.jpg"), "ret2"), (format!("{f}/film.mp4"), "film"),
        ] {
            assert_eq!(d.read(&rel), t, "{rel}\n{:#?}", d.all(""));
        }
        assert_eq!((r.photos, r.videos, r.retouched, r.others), (5, 1, 3, 4), "{r:?}");
        assert!(!r.copy && r.failed.is_empty(), "{r:?}");
        assert_eq!((r.photo_exports.as_deref(), r.video_exports.as_deref()), (d.at(e).to_str(), d.at(f).to_str()));
        assert_eq!(projects::load(&d.at(p)).unwrap().id, projects::load(&d.at(v)).unwrap().id);
        assert!(!d.at("Bureau/copie mariage").exists() && d.at("Bureau").is_dir(), "le dossier vidé part, pas celui du dessus");
        // « Annuler » : chaque fichier revient exactement où il était.
        assert_eq!(fsops::undo_moves(&r.moves).unwrap(), r.moves.len());
        assert_eq!(d.all(""), before);
        // Et on peut recommencer.
        d.stella(&["Bureau/copie mariage"]);
        assert_eq!(d.read(&format!("{p}/DOT/DSC_1.NEF")), "raw1");
    }

    /// Deux cartes avec les mêmes noms : rien n'est écrasé, et RAW + JPEG + réglages d'une même photo
    /// gardent le même nouveau nom.
    #[test]
    fn same_names_from_two_cards_stay_together() {
        let d = Disk::new("cartes");
        for (i, c) in ["100NIKON", "101NIKON"].iter().enumerate() {
            let m = i as u64 * 90;
            d.put_at(&format!("Vrac/{c}/DSC_0001.NEF"), &format!("raw{i}"), m);
            d.put_at(&format!("Vrac/{c}/CaptureOne/Settings/DSC_0001.NEF.cos"), &format!("cos{i}"), m);
            d.put_at(&format!("Vrac/{c}/DSC_0001.xmp"), &format!("xmp{i}"), m);
        }
        d.put_at("Vrac/101NIKON/DSC_0001.JPG", "jpg1", 90);
        d.stella(&["Vrac"]);
        let p = "PHOTOS/MARIAGES/2026/Stella";
        assert_eq!((d.read(&format!("{p}/DSC_0001.NEF")), d.read(&format!("{p}/DSC_0001.xmp"))), ("raw0".into(), "xmp0".into()));
        assert!(!d.has(&format!("{p}/DSC_0001.JPG")), "le JPEG de l'autre carte ne se colle pas à ce RAW");
        for (f, t) in [("DSC_0001 (2).NEF", "raw1"), ("DSC_0001 (2).JPG", "jpg1"), ("DSC_0001 (2).xmp", "xmp1"), ("CaptureOne/Settings/DSC_0001 (2).NEF.cos", "cos1"), ("CaptureOne/Settings/DSC_0001.NEF.cos", "cos0")] {
            assert_eq!(d.read(&format!("{p}/{f}")), t, "{f}");
        }
    }

    #[test]
    fn a_second_folder_keeps_its_name() {
        let d = Disk::new("second");
        // Un seul dossier, client vide : directement dans le projet, sans RAW ni 100NIKON.
        d.put("DCIM copie/RAW/100NIKON/DSC_1.NEF", "a");
        d.stella(&["DCIM copie"]);
        let p = "PHOTOS/MARIAGES/2026/Stella";
        assert!(d.has(&format!("{p}/DSC_1.NEF")));
        // Client déjà rempli : le nom du dossier d'origine reste.
        d.put_at("RAF/DSC_1.NEF", "b", 60);
        d.put_at("RAF/02_SELECTION/DSC_1.NEF", "bs", 60);
        d.stella(&["RAF"]);
        assert_eq!((d.read(&format!("{p}/RAF/DSC_1.NEF")), d.read(&format!("{p}/02_SELECTION/DSC_1.NEF"))), ("b".into(), "bs".into()), "{:#?}", d.all(""));
        // Deux dossiers d'un coup pour un client vide : pareil.
        d.put("Carte A/DSC_1.NEF", "c");
        d.put("Carte B/DSC_1.NEF", "d");
        let q = d.req("client", "Awa", &["Carte A", "Carte B"]);
        assert!(assign(None, &q).unwrap().failed.is_empty());
        let a = "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre";
        assert_eq!((d.read(&format!("{a}/Carte A/DSC_1.NEF")), d.read(&format!("{a}/Carte B/DSC_1.NEF"))), ("c".into(), "d".into()));
        // Des photos choisies une par une, avec leurs réglages ; celles qu'on n'a pas prises restent.
        for (f, t) in [("IMG_1.CR3", "e"), ("IMG_1.xmp", "ex"), ("IMG_2.CR3", "g"), ("IMG_2.JPG", "gj"), ("IMG_2.xmp", "gx"), ("CaptureOne/Settings/IMG_1.CR3.cos", "ec")] {
            d.put_at(&format!("Tri/{f}"), t, 200);
        }
        let r = assign(None, &d.req("client", "Awa", &["Tri/IMG_1.CR3", "Tri/IMG_2.JPG"])).unwrap();
        assert_eq!(r.photos, 2);
        assert!(d.has(&format!("{a}/IMG_1.CR3")) && d.has(&format!("{a}/IMG_1.xmp")) && d.has(&format!("{a}/CaptureOne/Settings/IMG_1.CR3.cos")) && d.has(&format!("{a}/IMG_2.JPG")));
        assert!(d.has("Tri/IMG_2.CR3") && d.has("Tri/IMG_2.xmp"), "le réglage reste avec le RAW");
    }

    /// Dossiers tirés au hasard, rangés l'un après l'autre chez le même client : rien de perdu, rien
    /// d'écrasé (vérifié par `stella`), et tout s'annule dans l'ordre inverse.
    #[test]
    fn random_folders_lose_nothing() {
        const DIRS: &[&str] = &["DOT", "CIVIL", "RAW", "100NIKON", "101NIKON", "CaptureOne", "CaptureOne/Settings", "Sélection", "02_SELECTION", "04_LIVRAISON", "Retouches", "Final", "Livraison HD", "Musique", "02_MONTAGE", "03_ASSETS", "Exports", "Output", "Film.fcpbundle", ".cache", "jour 1", "ARETOUCHER3444", "PRIVATE", "Nouveau dossier", "stella"];
        const FILES: &[&str] = &["DSC_1.NEF", "DSC_1.JPG", "dsc_1.jpg", "DSC_1.xmp", "DSC_1.NEF.cos", "DSC_1.NEF.xmp", "DSC_2.NEF", "DSC_2.tif", "C1.MP4", "C1.srt", "C1M01.XML", "C1.wav", "a.mp3", "film.prproj", "S.cosessiondb", "notes.txt", "sans extension", ".secret", "DSC_1 (2).NEF"];
        let mut x = 20_261_212u64;
        let mut rnd = |n: usize| { x ^= x << 13; x ^= x >> 7; x ^= x << 17; (x % n as u64) as usize };
        for round in 0..40 {
            let d = Disk::new(&format!("hasard{round}"));
            let start = d.all("");
            let mut k = 0;
            let mut done: Vec<(BTreeMap<String, String>, AssignReport)> = Vec::new();
            for step in 0..3 {
                let top = format!("Vrac{step}/{}", ["Stella", "RAF", "Retouches", "Nouveau dossier", "Lapka"][rnd(5)]);
                for _ in 0..1 + rnd(25) {
                    let mut p = top.clone();
                    for _ in 0..rnd(4) {
                        p = format!("{p}/{}", DIRS[rnd(DIRS.len())]);
                    }
                    k += 1;
                    // Quelques vrais doublons, et des fichiers de même taille.
                    let data = format!("{:04}", if rnd(6) == 0 { 7 } else { k });
                    d.put_at(&format!("{p}/{}", FILES[rnd(FILES.len())]), &data, rnd(3) as u64 * 30);
                }
                let before = d.all("");
                done.push((before, d.stella(&[&top])));
            }
            for (step, (before, r)) in done.into_iter().enumerate().rev() {
                assert_eq!(fsops::undo_moves(&r.moves).unwrap(), r.moves.len(), "tour {round}");
                // Les dossiers rangés plus tard sont déjà revenus : ils ne font pas partie de cette photo-là.
                let mut now = d.all("");
                now.retain(|f, _| (step + 1..3).all(|later| !f.starts_with(&format!("Vrac{later}/"))));
                assert_eq!(now, before, "tour {round}, dossier {step}");
            }
            assert!(start.is_empty());
        }
    }

    /// Client déjà suivi dans un ancien dossier : ses fichiers vont là, pas dans un second dossier.
    #[test]
    fn clients_of_the_old_tree_keep_their_folder() {
        let d = Disk::new("ancien");
        let old = "PHOTOS/MARIAGES/2026/12 - Décembre/Semaine 2 - 08 au 14 déc/Mariage Stella";
        d.put(&format!("{old}/DSC_1.NEF"), "a");
        projects::save(&d.at(old), &projects::Project { id: "s".into(), name: "Mariage Stella".into(), category: "mariage".into(), shoot_date: "2026-12-12".into(), ..Default::default() }).unwrap();
        d.put("WEDDING/DECEMBRE/Lapka/DSC_1.NEF", "l");
        projects::save(&d.at("WEDDING/DECEMBRE/Lapka"), &projects::Project { id: "l".into(), name: "Lapka".into(), category: "mariage".into(), created: 1_780_000_000_000, ..Default::default() }).unwrap();
        let l = list(&text(&d.0)).unwrap();
        assert_eq!(l.iter().map(|c| (c.name.as_str(), c.date.as_str())).collect::<Vec<_>>(), [("Mariage Stella", "2026-12-12"), ("Lapka", "2026-05-28")]);
        d.put("Reste/C0001.MP4", "v");
        d.put("Reste/DSC_2.NEF", "b");
        for (c, dir) in l.iter().zip([old, "WEDDING/DECEMBRE/Lapka"]) {
            let q = ClientReq { name: c.name.clone(), date: c.date.clone(), ..d.req("mariage", "", &["Reste"]) };
            let r = assign(None, &q).unwrap();
            assert_eq!(r.photo_dir.as_deref(), d.at(dir).to_str(), "{r:?}");
            assert!(d.has(&format!("{dir}/Reste/DSC_2.NEF")), "{:#?}", d.all(""));
            assert_eq!(r.video_dir.as_deref(), d.at("VIDEOS/MARIAGES/2026").join(&c.name).to_str());
            fsops::undo_moves(&r.moves).unwrap();
        }
        assert_eq!(list(&text(&d.0)).unwrap().len(), 2, "photo et vidéo réunies");
    }

    #[test]
    fn retouch_folders_go_apart_and_photos_only_keep_their_music() {
        let d = Disk::new("retouche");
        d.put("PHOTO RETOUCHE/Décembre/Stella/DSC_1.jpg", "r1");
        d.put("PHOTO RETOUCHE/Décembre/Awa/DSC_1.jpg", "autre");
        let r = d.stella(&["PHOTO RETOUCHE/Décembre/Stella"]);
        let e = "PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre";
        assert_eq!((r.photos, r.retouched, d.read(&format!("{e}/DSC_1.jpg"))), (0, 1, "r1".into()));
        assert!(d.has("PHOTO RETOUCHE/Décembre/Awa/DSC_1.jpg"));
        assert!(list(&text(&d.0)).unwrap().iter().any(|c| c.name == "Stella"), "le client existe, pour retrouver ses retouches");
        // Pas de vidéo : la musique et les documents restent avec les photos, rien n'est oublié.
        for f in ["DSC_2.NEF", "Musique/a.mp3", "notes.docx", "bizarre.xyz"] {
            d.put(&format!("Shooting/{f}"), f);
        }
        let r = d.stella(&["Shooting"]);
        assert_eq!((r.photos, r.others, r.video_dir), (1, 3, None));
        assert!(!d.at("Shooting").exists());
        // Un nom qui dit « final » mais plein de RAW : ce sont des photos brutes.
        d.put("Stella final/DSC_8.NEF", "brut");
        d.put("Stella final/04_LIVRAISON/DSC_8.jpg", "fini");
        let r = d.stella(&["Stella final"]);
        assert_eq!((r.photos, r.retouched), (1, 1));
    }

    #[test]
    fn sessions_and_montages_are_not_taken_apart() {
        let d = Disk::new("session");
        for f in ["Lapka.cosessiondb", "Capture/DSC_1.NEF", "Capture/CaptureOne/Settings/DSC_1.NEF.cos", "Selects/DSC_1.NEF", "Trash/DSC_9.NEF", "Output/DSC_1.jpg"] {
            d.put(&format!("Tout/Lapka/{f}"), f);
        }
        for f in ["Info.plist", "CurrentVersion.flexolibrary"] {
            d.put(&format!("Tout/Film.fcpbundle/{f}"), f);
        }
        for f in ["film.prproj", "Médias/C0001.MP4", "Médias/logo.png", "Exports/film.mp4"] {
            d.put(&format!("Tout/Montage Premiere/{f}"), f);
        }
        d.put("Tout/C0002.MP4", "rush");
        let before = d.all("");
        let r = d.stella(&["Tout"]);
        let (p, v) = ("PHOTOS/MARIAGES/2026/Stella", "VIDEOS/MARIAGES/2026/Stella");
        for f in ["Lapka.cosessiondb", "Capture/DSC_1.NEF", "Capture/CaptureOne/Settings/DSC_1.NEF.cos", "Selects/DSC_1.NEF", "Trash/DSC_9.NEF"] {
            assert!(d.has(&format!("{p}/Lapka/{f}")), "{f}\n{:#?}", d.all(""));
        }
        assert!(d.has("PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre/DSC_1.jpg"), "les exports de la session vont à part");
        assert!(d.has(&format!("{v}/02_MONTAGE/Film.fcpbundle/Info.plist")) && d.has(&format!("{v}/C0002.MP4")));
        assert!(d.has(&format!("{v}/02_MONTAGE/Montage Premiere/film.prproj")) && d.has(&format!("{v}/02_MONTAGE/Montage Premiere/Médias/logo.png")), "{:#?}", d.all(""));
        assert!(d.has("VIDEOS EXPORTEES/2026/Décembre/Stella - 12 décembre/film.mp4"));
        assert_eq!((r.photos, r.videos, r.retouched), (3, 2, 2));
        assert_eq!(fsops::undo_moves(&r.moves).unwrap(), r.moves.len());
        assert_eq!(d.all(""), before);
    }

    #[test]
    fn another_disk_is_copied_and_the_original_stays() {
        let d = Disk::new("copie");
        let s = Disk::new("copie-source");
        for (f, t) in [("DOT/DSC_1.NEF", "raw"), ("DOT/DSC_1.xmp", "x"), ("C0001.MP4", "clip"), ("Lapka/L.cosessiondb", "db"), ("Lapka/Capture/A.NEF", "a"), ("Retouches/DSC_1.jpg", "r")] {
            s.put(&format!("Stella copie/{f}"), t);
        }
        let mut q = d.req("mariage", "Stella", &[]);
        q.paths = vec![text(&s.at("Stella copie"))];
        let before = s.all("");
        let run = || { let p = place(&q).unwrap(); let src = sources(&p, &q.paths).unwrap(); assign_with(None, &p, src, true).unwrap() };
        let r = run();
        assert!(r.copy && r.moves.is_empty() && r.failed.is_empty(), "{r:?}");
        assert_eq!((r.photos, r.videos, r.retouched, s.all("")), (2, 1, 1, before.clone()));
        let p = "PHOTOS/MARIAGES/2026/Stella";
        assert!(d.has(&format!("{p}/DOT/DSC_1.xmp")) && d.has(&format!("{p}/Lapka/Capture/A.NEF")));
        // Recommencer (copie coupée) : seulement ce qui manque, pas de doublon.
        fs::remove_file(d.at(&format!("{p}/Lapka/Capture/A.NEF"))).unwrap();
        fs::remove_file(d.at(&format!("{p}/DOT/DSC_1.NEF"))).unwrap();
        let (n, r) = (d.all("").len(), run());
        assert_eq!((r.photos, r.videos, r.retouched, d.all("").len()), (2, 0, 0, n + 2), "{:#?}", d.all(""));
        assert_eq!(run().photos, 0);
        assert_eq!(s.all(""), before);
    }

    #[test]
    fn refusals_and_sheets() {
        let d = Disk::new("refus");
        d.put("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/DSC_1.NEF", "a");
        d.put("PHOTOS/CLIENTS/2026/Décembre/Yao - 14 décembre/DSC_2.NEF", "y");
        for (n, id) in [("Awa - 12 décembre", "a"), ("Yao - 14 décembre", "y")] {
            projects::save(&d.at(&format!("PHOTOS/CLIENTS/2026/Décembre/{n}")), &projects::Project { id: id.into(), name: n.into(), notes: format!("note {id}"), ..Default::default() }).unwrap();
        }
        let before = d.all("");
        let err = |cat: &str, paths: &[&str]| { let q = d.req(cat, "Stella", paths); let e = assign(None, &q).unwrap_err(); assert_eq!(preview(&q).unwrap_err(), e); e };
        assert!(err("mariage", &["absent"]).contains("introuvable"));
        assert!(err("mariage", &[""]).contains("disque entier"));
        assert!(err("mariage", &["PHOTOS"]).contains("contient le dossier"));
        assert!(err("mariage", &["PHOTOS/CLIENTS/2026/Décembre"]).contains("plusieurs projets"));
        assert!(err("mariage", &[]).contains("choisissez"));
        let mut q = d.req("mariage", "Stella", &["PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre"]);
        q.drive = text(&std::env::temp_dir());
        assert!(assign(None, &q).is_err(), "disque pas enregistré");
        assert_eq!(d.all(""), before);
        assert!(!d.at("PHOTOS/MARIAGES").exists(), "un refus ne crée rien");
        // Un seul projet suivi : ses photos passent chez Stella, sa fiche aussi (de côté), notes reprises.
        let r = d.stella(&["PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre"]);
        let s = d.at("PHOTOS/MARIAGES/2026/Stella");
        assert!(!d.at("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre").exists() && s.join("DSC_1.NEF").is_file());
        assert!(s.join(".planche.json.ancien").is_file());
        let p = projects::load(&s).unwrap();
        assert_eq!((p.name.as_str(), p.notes.as_str()), ("Stella", "note a"));
        fsops::undo_moves(&r.moves).unwrap();
        assert_eq!(projects::load(&d.at("PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre")).unwrap().id, "a");
        // Déjà chez ce client.
        d.put("PHOTOS/MARIAGES/2026/Stella/DOT/DSC_5.NEF", "z");
        assert!(err("mariage", &["PHOTOS/MARIAGES/2026/Stella/DOT"]).contains("déjà chez"));
        // Sélection en ligne en attente : ses liens casseraient.
        let y = d.at("PHOTOS/CLIENTS/2026/Décembre/Yao - 14 décembre");
        let mut p = projects::load(&y).unwrap();
        p.gallery = Some(online::Gallery { id: "abc".into(), ..Default::default() });
        projects::save(&y, &p).unwrap();
        assert!(err("mariage", &["PHOTOS/CLIENTS/2026/Décembre/Yao - 14 décembre"]).contains("en ligne"));
        // Disque occupé par un rangement.
        let _g = diskorg::busy_guard(&d.0).unwrap();
        d.put("Vrac/DSC_6.NEF", "v");
        assert!(assign(None, &d.req("mariage", "Stella", &["Vrac"])).is_err());
        assert!(d.has("Vrac/DSC_6.NEF"));
    }

    #[test]
    fn retouches_left_inside_are_found_and_rescued() {
        let d = Disk::new("abri");
        let month = "PHOTOS/CLIENTS/2026/Décembre";
        for (n, day) in [("Awa - 12 décembre", "2026-12-12"), ("Yao - 14 décembre", "2026-12-14")] {
            d.put(&format!("{month}/{n}/DSC_1.NEF"), "raw");
            d.put(&format!("{month}/{n}/02_SELECTION/DSC_1.NEF"), "raw");
            d.put(&format!("{month}/{n}/04_LIVRAISON/DSC_1.jpg"), &format!("fini {n}"));
            projects::save(&d.at(&format!("{month}/{n}")), &projects::Project { id: n.into(), shoot_date: day.into(), ..Default::default() }).unwrap();
        }
        d.put(&format!("{month}/Awa - 12 décembre/DOT/Livraison HD/DSC_2.jpg"), "hd");
        d.put(&format!("{month}/Awa - 12 décembre/CaptureOne/Cache/Previews/x.jpg"), "aperçu");
        d.put(&format!("{month}/Awa - 12 décembre/03_EXPORT/lisez.txt"), "pas une photo");
        let inside = |rel: &str| exports_inside(&text(&d.at(rel))).unwrap();
        assert_eq!(inside(&format!("{month}/Awa - 12 décembre")).files, 2);
        let m = inside(month);
        assert_eq!((m.files, m.dirs.len()), (3, 3), "{m:?}");
        assert_eq!(inside(&format!("{month}/Awa - 12 décembre/04_LIVRAISON")).files, 1, "le dossier choisi lui-même");
        assert!(exports_inside("/absent").is_err());
        // Une retouche différente du même nom est déjà à l'abri : gardée.
        let a = "PHOTOS RETOUCHEES/2026/Décembre/Awa - 12 décembre";
        d.put(&format!("{a}/DSC_1.jpg"), "autre version");
        let before = d.all("");
        // Tout le mois : chaque projet vers son propre dossier.
        let r = rescue_exports(&text(&d.at(month))).unwrap();
        assert_eq!((r.moved, r.failed.len()), (3, 0), "{r:?}");
        assert_eq!(r.dest, text(&d.at("PHOTOS RETOUCHEES/2026/Décembre")));
        assert_eq!((d.read(&format!("{a}/DSC_1.jpg")), d.read(&format!("{a}/DSC_1 (2).jpg"))), ("autre version".into(), "fini Awa - 12 décembre".into()));
        assert_eq!(d.read(&format!("{a}/DOT/Livraison HD/DSC_2.jpg")), "hd");
        assert_eq!(d.read("PHOTOS RETOUCHEES/2026/Décembre/Yao - 14 décembre/DSC_1.jpg"), "fini Yao - 14 décembre");
        assert!(d.has(&format!("{month}/Awa - 12 décembre/02_SELECTION/DSC_1.NEF")));
        assert_eq!(inside(month).files, 0);
        // Le dossier à part lui-même n'est jamais « à mettre à l'abri ».
        assert_eq!((inside("PHOTOS RETOUCHEES").files, inside("").files), (0, 0));
        assert_eq!(fsops::undo_moves(&r.moves).unwrap(), 3);
        assert_eq!(d.all(""), before);
        // La même retouche, identique, est déjà à l'abri : rien à craindre.
        d.put(&format!("{a}/DSC_1 (2).jpg"), "fini Awa - 12 décembre");
        assert_eq!(inside(&format!("{month}/Awa - 12 décembre")).files, 1);
        // Vidéo : même schéma.
        let v = "VIDEOS/CLIENTS/2026/Décembre/Awa - 12 décembre";
        d.put(&format!("{v}/03_EXPORT/film.mp4"), "film");
        projects::save(&d.at(v), &projects::Project { id: "v".into(), media: "video".into(), shoot_date: "2026-12-12".into(), ..Default::default() }).unwrap();
        rescue_exports(&text(&d.at(v))).unwrap();
        assert!(d.has("VIDEOS EXPORTEES/2026/Décembre/Awa - 12 décembre/film.mp4"));
    }

    /// Disque pas enregistré : l'abri est toujours HORS du dossier qui va être supprimé.
    #[test]
    fn rescue_never_lands_inside_the_deleted_folder() {
        let d = Disk::new("abri-dehors");
        fs::remove_dir_all(d.at(drives::MARKER_DIR)).unwrap();
        d.put("Mes shootings/Awa/DSC_1.NEF", "raw");
        d.put("Mes shootings/Awa/Retouches/DSC_1.jpg", "a");
        d.put("Mes shootings/PHOTOS RETOUCHEES/Yao/DSC_1.jpg", "y");
        let all = d.at("Mes shootings");
        assert_eq!(exports_inside(&text(&all)).unwrap().files, 2);
        let r = rescue_exports(&text(&all)).unwrap();
        assert_eq!((r.moved, exports_inside(&text(&all)).unwrap().files), (2, 0), "{r:?}");
        assert!(r.moves.iter().all(|m| !Path::new(&m.1).starts_with(&all)), "{r:?}");
    }

    /// Tout ce qui est fini compte, quel que soit le nom du dossier ; les photos de l'appareil, non.
    /// Après la mise à l'abri, plus rien ne reste et tout peut s'annuler.
    #[test]
    fn nothing_finished_is_missed_before_a_deletion() {
        let old = "PHOTOS/MARIAGES/2025/12 - Décembre/Semaine 3 - 15 au 21 déc/16 décembre/Stella";
        let cases: &[(&str, usize)] = &[
            ("CaptureOne/Output/a.jpg", 1), ("CaptureOne/Output/b.tif", 1), ("CaptureOne/Session/Retouches/c.jpg", 1),
            ("02_SELECTION/DSC_1.psd", 1), ("02_SELECTION/DSC_1.tif", 1), ("DSC_1-retouche.jpg", 1), ("DSC_1-Modifier.tif", 1), ("DSC_1.psd", 1),
            ("HD/DSC_1.jpg", 1), ("JPG/Awa portrait.jpg", 1), ("EN_COURS/a.psd", 1), ("Pour le client/DSC_1.jpg", 1), ("Album/DSC_1.jpg", 1),
            ("02_MONTAGE/Awa final.mp4", 1), ("02_MONTAGE/Awa.mp4", 1), ("Film/Awa.mp4", 1), ("Stella film final.mp4", 1),
            ("DOT/Eglise/Suite/Encore/Plus bas/04_LIVRAISON/DSC_1.jpg", 1),
            // Appareil, réglages, montage, petites images de l'application : rien à craindre.
            ("DSC_1.JPG", 0), ("JPG/DSC_1.JPG", 0), ("JPG/DSC_9.JPG", 0), ("02_SELECTION/DSC_1.JPG", 0), ("CaptureOne/Cache/Previews/a.jpg", 0), ("ENVOI_SELECTION/a.jpg", 0),
            ("C0001.MP4", 0), ("03_ASSETS/logo.psd", 0), ("02_MONTAGE/C0001.MP4", 0), ("Finale Miss CI_001.mp4", 0),
        ];
        for (i, (f, want)) in cases.iter().enumerate() {
            for (k, base) in ["PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre", old].into_iter().enumerate() {
                let d = Disk::new(&format!("garde{i}-{k}"));
                d.put(&format!("{base}/DSC_1.NEF"), "raw");
                if k == 0 {
                    projects::save(&d.at(base), &projects::Project { id: "a".into(), shoot_date: "2026-12-12".into(), ..Default::default() }).unwrap();
                }
                d.put(&format!("{base}/{f}"), f);
                let before = d.all("");
                let whole = ["PHOTOS/CLIENTS", "PHOTOS/MARIAGES"][k];
                for dir in [base, whole] {
                    let n = exports_inside(&text(&d.at(dir))).unwrap();
                    assert_eq!(n.files, *want, "{f} dans {dir} : {n:?}");
                }
                let r = rescue_exports(&text(&d.at(whole))).unwrap();
                assert_eq!((r.moved, r.failed.len(), exports_inside(&text(&d.at(whole))).unwrap().files), (*want, 0, 0), "{f}");
                assert!(d.has(&format!("{base}/DSC_1.NEF")) && r.moves.iter().all(|m| m.1.contains(" RETOUCHEES") || m.1.contains(" EXPORTEES")), "{r:?}");
                fsops::undo_moves(&r.moves).unwrap();
                assert_eq!(d.all(""), before);
            }
        }
    }

    #[test]
    fn a_delivery_with_its_raws_and_a_late_jpeg_are_seen() {
        let d = Disk::new("garde-mixte");
        // « Awa final » : des JPEG de la même heure que leur RAW viennent de l'appareil, plus tard non.
        for (n, minutes, want) in [("Livraison Awa", 0, 2), ("Awa final", 0, 0), ("Stella final", 24 * 60, 2)] {
            for f in ["DSC_1", "DSC_2"] {
                d.put(&format!("PHOTOS/{n}/{f}.NEF"), &format!("{n}{f}"));
                d.put_at(&format!("PHOTOS/{n}/{f}.JPG"), &format!("{n}{f}j"), minutes);
            }
            assert_eq!(exports_inside(&text(&d.at(&format!("PHOTOS/{n}")))).unwrap().files, want, "{n}");
        }
        // Le JPEG exporté le lendemain à côté de son RAW ; celui de l'appareil porte la même heure.
        d.put_at("PHOTOS/Yao/DSC_1.NEF", "r1", 0);
        d.put_at("PHOTOS/Yao/DSC_1.jpg", "j1", 24 * 60);
        d.put_at("PHOTOS/Yao/DSC_2.NEF", "r2", 0);
        d.put_at("PHOTOS/Yao/DSC_2.JPG", "j2", 0);
        assert_eq!(exports_inside(&text(&d.at("PHOTOS/Yao"))).unwrap().files, 1);
    }

    #[test]
    fn retouches_among_the_raws_go_apart() {
        let d = Disk::new("melange");
        for f in ["DSC_1.NEF", "DSC_1.xmp", "DSC_1.JPG", "DSC_1-retouche.jpg", "DSC_1.psd", "DSC_1-Modifier.tif", "Pour le client/DSC_1.jpg", "Album/p1.jpg", "HD/DSC_1.jpg", "C0001.MP4", "Stella film final.mp4", "02_MONTAGE/Stella final.mp4", "CaptureOne/Output/c.jpg"] {
            d.put(&format!("Vrac/{f}"), f);
        }
        let before = d.all("");
        let r = d.stella(&["Vrac"]);
        let raw: Vec<String> = d.all("PHOTOS").into_keys().chain(d.all("VIDEOS").into_keys()).collect();
        assert_eq!(raw, ["PHOTOS/MARIAGES/2026/Stella/DSC_1.JPG", "PHOTOS/MARIAGES/2026/Stella/DSC_1.NEF", "PHOTOS/MARIAGES/2026/Stella/DSC_1.xmp", "VIDEOS/MARIAGES/2026/Stella/C0001.MP4"]);
        assert_eq!(r.retouched, 9);
        for t in ["PHOTOS/MARIAGES/2026/Stella", "VIDEOS/MARIAGES/2026/Stella"] {
            assert_eq!(exports_inside(&text(&d.at(t))).unwrap().files, 0);
        }
        fsops::undo_moves(&r.moves).unwrap();
        assert_eq!(d.all(""), before);
    }

    /// Le projet Awa devient celui de Stella : ses retouches, déjà à part, suivent. « Annuler » remet
    /// tout, y compris les dossiers vides, et ne laisse ni client ni notes.
    #[test]
    fn retouches_already_apart_follow_and_undo_is_complete() {
        let d = Disk::new("suit");
        let a = "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre";
        let e = "PHOTOS RETOUCHEES/2026/Décembre/Awa - 12 décembre";
        d.put(&format!("{a}/DSC_1.NEF"), "raw");
        d.put(&format!("{e}/Album/DSC_1.jpg"), "fini");
        fs::create_dir_all(d.at(&format!("{a}/02_SELECTION"))).unwrap();
        fs::create_dir_all(d.at("PHOTOS/MARIAGES")).unwrap();
        projects::save(&d.at(a), &projects::Project { id: "a".into(), notes: "acompte".into(), deliver_count: Some(20), shoot_date: "2026-12-12".into(), ..Default::default() }).unwrap();
        let dirs = |d: &Disk| { let mut v = tree(&d.0); v.sort(); v };
        let before = (d.all(""), dirs(&d));
        let r = d.stella(&[a]);
        assert_eq!((r.photos, r.retouched), (1, 1));
        assert_eq!(d.read("PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre/Album/DSC_1.jpg"), "fini");
        assert_eq!(projects::load(&d.at("PHOTOS/MARIAGES/2026/Stella")).unwrap().deliver_count, Some(20));
        fsops::undo_moves(&r.moves).unwrap();
        assert_eq!((d.all(""), dirs(&d)), before);
        // Client créé d'abord par le photographe : il reste, sans les notes d'Awa.
        create(&ClientReq { photo: true, ..d.req("mariage", "Stella", &[]) }).unwrap();
        let r = d.stella(&[a]);
        fsops::undo_moves(&r.moves).unwrap();
        let p = projects::load(&d.at("PHOTOS/MARIAGES/2026/Stella")).unwrap();
        assert_eq!((p.notes.as_str(), p.deliver_count), ("", None));
        assert!(d.at(&format!("{a}/02_SELECTION")).is_dir());
    }

    /// Sélection déjà récupérée et album envoyé : liens, remarques et photos suivent chez le client.
    #[test]
    fn gallery_and_album_follow_the_client() {
        use crate::online::{Gallery, Remark};
        let d = Disk::new("galerie");
        let a = "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre";
        let to = "PHOTOS/MARIAGES/2026/Stella";
        d.put(&format!("{a}/01_RAW/DSC_1.NEF"), "raw");
        d.put(&format!("{a}/DSC_2.NEF"), "raw 2");
        fs::create_dir_all(d.at("PHOTOS/MARIAGES")).unwrap();
        let g = |id: &str, f: &str| Gallery {
            id: id.into(), applied_at: Some(1), files: [("DSC.jpg".to_string(), f.to_string())].into(),
            notes: [("DSC.jpg".to_string(), Remark { love: true, text: "enlever le bouton".into() })].into(), ..Default::default()
        };
        projects::save(&d.at(a), &projects::Project { id: "a".into(), shoot_date: "2026-12-12".into(), gallery: Some(g("g1", "01_RAW/DSC_1.NEF")), album: Some(g("al1", "DSC_2.NEF")), ..Default::default() }).unwrap();
        let before = d.all("");
        let r = d.stella(&[a]);
        let p = projects::load(&d.at(to)).unwrap();
        for (x, id, want) in [(p.gallery.clone().unwrap(), "g1", "raw"), (p.album.unwrap(), "al1", "raw 2")] {
            assert_eq!((x.id.as_str(), x.notes["DSC.jpg"].text.as_str()), (id, "enlever le bouton"));
            assert_eq!(d.read(&format!("{to}/{}", x.files["DSC.jpg"])), want);
        }
        fsops::undo_moves(&r.moves).unwrap();
        assert_eq!(d.all(""), before);
        // Le client a déjà sa sélection en ligne : on ne choisit pas à la place du photographe.
        create(&ClientReq { photo: true, ..d.req("mariage", "Stella", &[]) }).unwrap();
        let mut p = projects::load(&d.at(to)).unwrap();
        p.gallery = Some(g("g2", "x.NEF"));
        projects::save(&d.at(to), &p).unwrap();
        let e = assign(None, &d.req("mariage", "Stella", &[a])).err().unwrap();
        assert!(e.contains("chacun une sélection en ligne"), "{e}");
    }

    /// Disque exFAT : « ._DSC_1.NEF » porte les étiquettes du Finder.
    #[test]
    fn finder_doubles_follow_the_photo() {
        let d = Disk::new("doubles");
        d.put("Vrac/DSC_1.NEF", "raw");
        d.put("Vrac/._DSC_1.NEF", "étiquettes");
        let before = d.all("");
        let r = d.stella(&["Vrac"]);
        assert_eq!(d.read("PHOTOS/MARIAGES/2026/Stella/._DSC_1.NEF"), "étiquettes");
        fsops::undo_moves(&r.moves).unwrap();
        assert_eq!(d.all(""), before);
    }

    #[test]
    fn a_camera_name_is_not_just_capitals_and_a_digit() {
        for n in ["DSC_0001", "_DSC0001", "DSC_1", "DSCF1234", "IMG_0001", "IMG_E1234", "IMG_20261212_101010", "PXL_20261212_101010123", "C0001", "5A3A1234", "P1000001", "L1000001", "GX010001", "DJI_0001", "DJI_20261212101010_0001_D", "MVI_0001", "A001C001_261212_R1AB", "A001_12121010_C001", "20261212_101010", "00001", "DSC_0001 (2)"] {
            assert!(camera_stem(n), "{n}");
        }
        for n in ["LAPKA_001", "LAPKA-1", "STELLA_V2", "TEASER_1", "STELLA-1", "DSC_0001_OK", "DSC_0001-NB", "AWA2026", "C0001_V2", "DSC_0001_V2", "yao_1080p", "Stella", "STELLA", "V3"] {
            assert!(!camera_stem(n), "{n}");
        }
    }

    /// Exporté une semaine après, sous un nom en capitales ou sans mot « final » : vu quand même.
    #[test]
    fn exports_named_like_the_client_are_seen() {
        let base = "PHOTOS/CLIENTS/2026/Décembre/LAPKA - 12 décembre";
        let week = 7 * 24 * 60;
        let cases: &[(&str, u64, usize)] = &[
            ("DSC_0001-NB.jpg", week, 1), ("DSC_0001-2.jpg", week, 1), ("DSC_0001_OK.jpg", week, 1), ("LAPKA_001.jpg", week, 1), ("JPG/LAPKA-1.jpg", week, 1),
            ("02_SELECTION/DSC_0001-2.jpg", week, 1), ("02_SELECTION/DSC_0001_NB.jpg", week, 1),
            ("02_MONTAGE/STELLA_V2.mp4", week, 1), ("02_MONTAGE/TEASER_1.mp4", week, 1), ("02_MONTAGE/STELLA-1.mov", week, 1),
            ("Teaser Stella.mp4", week, 1), ("STELLA_V2.mp4", week, 1), ("Stella.mp4", week, 1),
            ("Yao teaser.mp4", week, 1), ("Film Yao.mov", week, 1), ("Yao et Ama V3.mp4", week, 1), ("Yao mariage HD.mp4", week, 1), ("yao_1080p.mp4", week, 1), ("C0001_V2.mp4", week, 1), ("C0001_1.mp4", week, 1), ("02_MONTAGE/C0001_V2.mp4", week, 1),
            // Renommé pour ne rien écraser à l'import, autre photo de l'appareil, téléphone.
            ("DSC_0001-1.JPG", 0, 0), ("DSC_0001 (2).JPG", 0, 0), ("DSC_0002.JPG", 0, 0), ("IMG_20261212_101010.jpg", week, 0), ("DJI_0004.MP4", 0, 0), ("C0001-1.MP4", 60, 0), ("C0002.MP4", week, 0), ("WhatsApp Video.mp4", week, 0),
        ];
        for (i, (f, at, want)) in cases.iter().enumerate() {
            let d = Disk::new(&format!("nomme{i}"));
            d.put(&format!("{base}/DSC_0001.NEF"), "raw");
            d.put(&format!("{base}/C0001.MP4"), "rush");
            d.put_at(&format!("{base}/{f}"), f, *at);
            projects::save(&d.at(base), &projects::Project { id: "a".into(), shoot_date: "2026-12-12".into(), ..Default::default() }).unwrap();
            assert_eq!(exports_inside(&text(&d.at(base))).unwrap().files, *want, "{f}");
        }
        // Rushes renommés par le photographe : une série, pas des films.
        let d = Disk::new("nomme-serie");
        for i in 0..8 {
            d.put(&format!("VIDEOS/Yao/Yao_{i:03}.mp4"), &format!("{i}"));
        }
        d.put("VIDEOS/Yao/C0001.MP4", "rush");
        assert_eq!(exports_inside(&text(&d.at("VIDEOS/Yao"))).unwrap().files, 0);
    }

    #[test]
    fn scans_are_originals() {
        let d = Disk::new("scans");
        for i in 1..4 {
            d.put(&format!("PHOTOS/Projet Awa/Scan {i}.tif"), &format!("{i}"));
            d.put(&format!("Argentique/img00{i}.tif"), &format!("s{i}"));
        }
        d.put("Argentique/DSC_1.NEF", "raw");
        d.put("Argentique/DSC_1.tif", "fini");
        assert_eq!(exports_inside(&text(&d.at("PHOTOS/Projet Awa"))).unwrap().files, 0);
        assert_eq!(exports_inside(&text(&d.at("Argentique"))).unwrap().files, 1);
        let r = d.stella(&["Argentique"]);
        assert_eq!((r.photos, r.retouched), (4, 1), "{:?}", r.moves);
        assert!(d.has("PHOTOS/MARIAGES/2026/Stella/img001.tif"));
        assert!(d.has("PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre/DSC_1.tif"));
    }

    #[test]
    fn raws_never_go_with_the_retouches() {
        let d = Disk::new("raw-retouches");
        for f in ["Retouches/DSC_1.NEF", "Retouches/DSC_1.xmp", "Retouches/DSC_1.jpg", "Retouches/DSC_2.jpg", "Sélection finale/DSC_3.NEF", "Sélection finale/DSC_3.JPG", "Sélection finale/DSC_4.jpg", "Sélection finale/DSC_5.jpg"] {
            d.put(&format!("Vrac/{f}"), f);
        }
        assert_eq!(exports_inside(&text(&d.at("Vrac"))).unwrap().files, 4);
        let before = d.all("");
        let r = d.stella(&["Vrac"]);
        let out: Vec<String> = d.all("PHOTOS RETOUCHEES").into_keys().map(|k| label(Path::new(&k))).collect();
        assert_eq!(out, ["DSC_1.jpg", "DSC_2.jpg", "DSC_4.jpg", "DSC_5.jpg"], "{:?}", r.moves);
        assert!(d.has("PHOTOS/MARIAGES/2026/Stella/DSC_1.NEF") && d.has("PHOTOS/MARIAGES/2026/Stella/DSC_1.xmp"), "{:?}", r.moves);
        fsops::undo_moves(&r.moves).unwrap();
        assert_eq!(d.all(""), before);
        // Mise à l'abri avant une suppression : pareil.
        let r = rescue_exports(&text(&d.at("Vrac"))).unwrap();
        assert!(r.moved == 4 && r.moves.iter().all(|m| !m.1.ends_with(".NEF") && !m.1.ends_with(".xmp")), "{r:?}");
    }

    /// Deux Stella le même jour : les retouches vont dans le dossier que la fiche indiquera.
    #[test]
    fn a_namesake_gets_her_own_retouches() {
        let d = Disk::new("homonyme");
        create(&ClientReq { photo: true, ..d.req("client", "Stella", &[]) }).unwrap();
        d.put("PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre/DSC_9.jpg", "autre");
        d.put("Vrac/DSC_1.NEF", "raw");
        d.put("Vrac/Retouches/DSC_1.jpg", "fini");
        let r = d.stella(&["Vrac"]);
        let to = "PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre (2)";
        assert_eq!(d.read(&format!("{to}/DSC_1.jpg")), "fini", "{:?}", r.moves);
        assert_eq!(projects::export_dir(&d.at("PHOTOS/MARIAGES/2026/Stella")), d.at(to));
        assert_eq!(r.photo_exports, Some(text(&d.at(to))));
    }

    #[test]
    fn rushes_under_a_vague_name_stay_rushes() {
        let d = Disk::new("vague");
        for n in ["Master class Yao", "Traité", "rendu"] {
            for i in 1..4 {
                d.put(&format!("Vrac/{n}/C000{i}.MP4"), &format!("{n}{i}"));
            }
            assert_eq!(exports_inside(&text(&d.at(&format!("Vrac/{n}")))).unwrap().files, 0, "{n}");
        }
        let r = d.stella(&["Vrac"]);
        assert_eq!((r.videos, r.retouched), (9, 0), "{:?}", r.moves);
        d.put("Vrac2/Rendu/Awa.mp4", "film");
        assert_eq!(exports_inside(&text(&d.at("Vrac2/Rendu"))).unwrap().files, 1);
    }
}

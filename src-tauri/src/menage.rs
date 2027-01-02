//! « Faire de la place » : la carte d'un disque (ce qui prend de la place, où), les dossiers oubliés,
//! les gros fichiers et ce que les logiciels refont tout seuls. Le photographe choisit, tout est mis de
//! côté sur le même disque (immédiat, même pour 300 Go), puis il remet ou supprime pour de bon.
//!
//! Règles de sécurité :
//! - l'analyse ne modifie rien, et rien n'est proposé d'office en dehors des caches ;
//! - ce qui part est mis de côté dans `.planche/corbeille` (voir `corbeille.rs`) ; seul un clic confirmé
//!   du photographe l'efface pour de bon ;
//! - les retouches, les livraisons, les catalogues et les bibliothèques de logiciels sont gardés : un
//!   dossier qui en contient ne part pas en entier, on choisit dedans ;
//! - juste avant de partir, chaque élément est relu : s'il a changé depuis l'analyse, il reste.

use crate::corbeille::{self, Kept};
use crate::dedupe::{safe_abs, Prog};
use crate::{diskorg, drives, fsops, projects, render};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, UNIX_EPOCH};
use tauri::AppHandle;

const MIB: u64 = 1024 * 1024;
/// En dessous, un dossier oublié ne vaut pas une décision.
const MIN_OLD: u64 = 20 * MIB;
/// Un fichier seul, oublié dans un dossier encore utilisé.
const MIN_LOOSE: u64 = 50 * MIB;
const MIN_BIG: u64 = 300 * MIB;
/// Lignes renvoyées à l'écran, les plus grosses d'abord.
const MAX_ROWS: usize = 400;
const DAY: u64 = 86_400_000;
const STOPPED: &str = "Arrêté.";

// ---------- parcours ----------

struct FRec {
    name: String,
    size: u64,
    /// Dernière modification (ms) ; 0 : date inconnue ou absurde.
    at: u64,
}

#[derive(Default)]
struct Node {
    rel: String,
    kids: Vec<usize>,
    files: Vec<FRec>,
    /// À garder (retouches, catalogue…), ce dossier et tout ce qu'il contient.
    lock: Option<&'static str>,
    /// Refait tout seul par un logiciel.
    safe: Option<&'static str>,
    /// Ne part pas en entier : on l'ouvre et on choisit dedans.
    open: Option<&'static str>,
    note: Option<&'static str>,
    /// Un shooting : proposé d'un bloc même s'il n'a que des sous-dossiers.
    shoot: bool,
    gone: bool,
    // Totaux, sous-dossiers compris.
    bytes: u64,
    count: usize,
    newest: u64,
    /// RAW, images, vidéos, autres.
    kinds: [u64; 4],
    photos: usize,
}

struct Scan {
    root: PathBuf,
    nodes: Vec<Node>,
    at: HashMap<String, usize>,
}

static LAST: Mutex<Option<Scan>> = Mutex::new(None);

fn mtime(md: &fs::Metadata, now: u64) -> u64 {
    let t = md.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
    // Avant 2000 : horloge jamais réglée. Dans le futur : compté comme aujourd'hui.
    if t < 946_684_800_000 { 0 } else { t.min(now) }
}

/// Ce que les logiciels recréent tout seuls.
fn cache_dir(parent: &str, name: &str) -> Option<&'static str> {
    let n = name.to_lowercase();
    match n.as_str() {
        "cache" if parent.eq_ignore_ascii_case("CaptureOne") => Some("Aperçus de Capture One, refaits tout seuls"),
        "cacheclip" => Some("Cache de DaVinci Resolve, refait tout seul"),
        "media cache" | "media cache files" | "peak files" => Some("Cache d'Adobe, refait tout seul"),
        "adobe premiere pro video previews" | "adobe premiere pro audio previews" => Some("Aperçus de Premiere Pro, refaits tout seuls"),
        _ if n.ends_with("previews.lrdata") && !n.ends_with("smart previews.lrdata") => Some("Aperçus de Lightroom, refaits tout seuls"),
        _ => None,
    }
}

fn locked_file(name: &str) -> bool {
    ["lrcat", "cocatalogdb", "cosessiondb"].contains(&diskorg::ext_of(name).as_str())
}

fn unfinished(name: &str) -> bool {
    ["crdownload", "part", "partial", "opdownload"].contains(&diskorg::ext_of(name).as_str())
}

fn is_raw(name: &str) -> bool {
    diskorg::kind_code(name) == 0
}

/// Lit tout ce qu'il y a sous `start` (chemin relatif au disque). Le premier nœud est `start`.
fn walk(root: &Path, start: &str, now: u64, job: &str, prog: &mut Prog) -> Result<Vec<Node>, String> {
    let l = diskorg::layout_of(root);
    let cache = render::CACHE_DIR.get().cloned();
    let exports: Vec<String> = [&l.photo_exports, &l.video_exports].iter().filter(|x| !x.is_empty()).map(|x| diskorg::fold(x)).collect();
    let make = |rel: String, up: Option<&Node>| -> Node {
        let name = diskorg::last_comp(&rel).to_string();
        let parent = diskorg::last_comp(diskorg::parent_rel(&rel));
        let mut n = Node { lock: up.and_then(|u| u.lock), safe: up.and_then(|u| u.safe), ..Default::default() };
        if !rel.is_empty() && n.safe.is_none() {
            n.safe = cache_dir(parent, &name);
        }
        if !rel.is_empty() && n.lock.is_none() && n.safe.is_none() {
            n.lock = match diskorg::ext_of(&name).as_str() {
                "app" => Some("Application"),
                e if diskorg::PACKAGES.contains(&e) => Some("Bibliothèque d'un logiciel"),
                _ if crate::sauvegarde::is_home(&name) => Some("Vos sauvegardes : je n'y touche pas"),
                _ if drives::off_limits_name(&name) => Some("« Pas concerné » : je n'y touche pas"),
                _ if exports.contains(&diskorg::fold(&rel)) || diskorg::retouch_dir(&name) || diskorg::finished_rel(&l, &rel) => Some("Retouches ou livraison"),
                _ => None,
            };
            let mut c = rel.split('/');
            let first = c.next().unwrap_or("");
            let named = l.tree() == drives::Tree::Nom && l.categories.iter().any(|k| diskorg::same(first, &k.folder));
            let deep = c.count();
            if (diskorg::same(first, &l.photos) || diskorg::same(first, &l.videos)) && deep <= 1 || named && deep == 0 {
                n.open = Some("Grand dossier de rangement : ouvrez-le pour choisir dedans");
            }
            // CLIENTS/Awa/PHOTOS/Shooting 1
            n.shoot = named && deep == 3 && l.named_shoot(rel.split('/')).is_some();
        }
        n.rel = rel;
        n
    };
    let mut nodes = vec![make(start.to_string(), None)];
    // Retouches plus haut dans le chemin : ce dossier est gardé aussi.
    let mut up = diskorg::parent_rel(start);
    while !up.is_empty() {
        let u = make(up.to_string(), None);
        nodes[0].lock = nodes[0].lock.or(u.lock);
        nodes[0].safe = nodes[0].safe.or(u.safe);
        up = diskorg::parent_rel(up);
    }
    let mut stack = vec![0usize];
    let mut done = 0;
    while let Some(i) = stack.pop() {
        if diskorg::cancelled(job) {
            return Err(STOPPED.into());
        }
        done += 1;
        prog.emit("parcours", done, 0, &nodes[i].rel, false);
        let dir = diskorg::abs(root, &nodes[i].rel);
        let Ok(rd) = fs::read_dir(&dir) else {
            nodes[i].open = Some("Un dossier est illisible dedans");
            continue;
        };
        // Dans un cache ou une bibliothèque, tout se compte : ce n'est qu'un bloc.
        let block = nodes[i].safe.is_some() || nodes[i].lock.is_some();
        let mut dirs = Vec::new();
        for e in rd {
            let Ok(e) = e else {
                nodes[i].open = Some("Un fichier est illisible dedans");
                continue;
            };
            let name = e.file_name().to_string_lossy().into_owned();
            let Ok(t) = e.file_type() else { continue };
            if t.is_symlink() {
                continue;
            }
            if t.is_dir() {
                if cache.as_ref().is_some_and(|c| *c == e.path()) || (!block && diskorg::skip_dir(&name) && !drives::off_limits_name(&name)) {
                    continue;
                }
                dirs.push(name);
                continue;
            }
            if name == projects::FILE {
                nodes[i].shoot = true;
                nodes[i].note = projects::load(&dir).map(|p| if p.status == "livre" { "Projet livré" } else { "Projet pas marqué livré" });
                continue;
            }
            if !block && (diskorg::junk(&name) || name.starts_with('.')) {
                continue;
            }
            let Ok(md) = e.metadata() else {
                nodes[i].open = Some("Un fichier est illisible dedans");
                continue;
            };
            if diskorg::ext_of(&name) == "cosessiondb" {
                // Une séance part avec son dossier : elle ne sert qu'à lui.
                nodes[i].shoot = true;
                nodes[i].note = nodes[i].note.or(Some("Séance Capture One"));
            }
            nodes[i].files.push(FRec { size: md.len(), at: mtime(&md, now), name });
        }
        dirs.sort();
        if dirs.iter().any(|d| diskorg::is_work_copy(d)) {
            nodes[i].shoot = true;
        }
        for d in dirs {
            let n = make(diskorg::join_rel(&nodes[i].rel, &d), Some(&nodes[i]));
            let k = nodes.len();
            nodes[i].kids.push(k);
            nodes.push(n);
            stack.push(k);
        }
    }
    total(&mut nodes);
    Ok(nodes)
}

/// Totaux de bas en haut (un sous-dossier est toujours rangé après son parent).
fn total(nodes: &mut [Node]) {
    for i in (0..nodes.len()).rev() {
        let (mut bytes, mut count, mut newest, mut kinds, mut photos) = (0, 0, 0, [0u64; 4], 0);
        let mut open = nodes[i].open;
        for f in &nodes[i].files {
            let k = diskorg::kind_code(&f.name);
            bytes += f.size;
            count += 1;
            newest = newest.max(f.at);
            kinds[k.min(3) as usize] += f.size;
            photos += (k < 2) as usize;
            if nodes[i].lock.is_none() && matches!(diskorg::ext_of(&f.name).as_str(), "lrcat" | "cocatalogdb") {
                open = open.or(Some("Un catalogue est dedans : ouvrez-le pour choisir le reste"));
            }
        }
        for &k in &nodes[i].kids {
            let n = &nodes[k];
            bytes += n.bytes;
            count += n.count;
            newest = newest.max(n.newest);
            (0..4).for_each(|j| kinds[j] += n.kinds[j]);
            photos += n.photos;
            if n.count > 0 && nodes[i].lock.is_none() {
                open = open.or(n.lock.map(|w| if w.contains("Pas concerné") { "Un dossier « pas concerné » est dedans : ouvrez-le pour choisir le reste" } else if w.starts_with("Retouches") { "Vos retouches sont dedans : ouvrez-le pour choisir le reste" } else { "Un catalogue ou une application est dedans : ouvrez-le" })).or(n.open);
            }
        }
        let n = &mut nodes[i];
        (n.bytes, n.count, n.newest, n.kinds, n.photos, n.open) = (bytes, count, newest, kinds, photos, open);
    }
}

// ---------- lignes montrées ----------

/// Ce qu'une ligne désigne : un dossier, un fichier, ou tous les RAW posés directement dans un dossier.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum What {
    Dir,
    File,
    Raws,
    /// Les photos et vidéos posées directement dans un dossier : on l'ouvre pour choisir dedans.
    Ici,
    /// Tous les RAW d'un shooting, sous-dossiers compris. Ses TIF, ses JPEG et ses retouches restent.
    Bruts,
}

/// Ce que « Supprimer les RAW, garder les TIF » ferait d'un shooting.
#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Bruts {
    pub raws: usize,
    pub bytes: u64,
    /// TIFF et PSD qui restent (dossier à part compris) : zéro, on prévient avant.
    pub tifs: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub what: What,
    pub rel: String,
    pub bytes: u64,
    pub files: usize,
    pub photos: usize,
    pub newest: u64,
    pub kinds: [u64; 4],
    /// À garder : ne se coche pas.
    pub lock: Option<&'static str>,
    /// Ne part pas en entier.
    pub open: Option<&'static str>,
    pub safe: Option<&'static str>,
    pub note: Option<&'static str>,
    /// Un shooting avec des RAW : on peut supprimer les RAW et garder le reste.
    pub bruts: Option<Bruts>,
    /// Sous-dossiers pas vides : sans eux, un dossier de photos montre tout de suite ses photos.
    pub dirs: usize,
    /// Quelques photos ou vidéos de dedans (chemins complets).
    pub samples: Vec<String>,
}

/// Une photo ou une vidéo de l'aperçu, qui se choisit seule.
#[derive(Serialize, Clone, Debug)]
pub struct Shot {
    pub path: String,
    pub rel: String,
    pub bytes: u64,
    pub lock: Option<&'static str>,
}

impl Scan {
    fn node(&self, rel: &str) -> Result<usize, String> {
        self.at.get(rel).copied().filter(|&i| !self.nodes[i].gone).ok_or_else(|| "Ce dossier a changé : relancez l'analyse.".into())
    }

    fn path(&self, i: usize, f: usize) -> String {
        diskorg::abs(&self.root, &self.nodes[i].rel).join(&self.nodes[i].files[f].name).to_string_lossy().into_owned()
    }

    /// `n` photos réparties du début à la fin (les JPEG d'abord s'il y en a assez), sinon des vidéos.
    fn samples(&self, i: usize, deep: bool, raws: bool, n: usize) -> Vec<String> {
        let mut by: [Vec<(usize, usize)>; 3] = Default::default();
        let mut stack = vec![i];
        while let Some(d) = stack.pop() {
            if self.nodes[d].safe.is_some() {
                continue;
            }
            for (f, r) in self.nodes[d].files.iter().enumerate() {
                let k = diskorg::kind_code(&r.name);
                if diskorg::is_media(k) && (!raws || k == 0) {
                    by[k as usize].push((d, f));
                }
            }
            if deep {
                stack.extend(&self.nodes[d].kids);
            }
        }
        let [raw, img, vid] = by;
        let mut all = if img.len() >= n.min(20) { img } else if raw.is_empty() && img.is_empty() { vid } else { raw.into_iter().chain(img).collect() };
        all.sort_by(|a, b| (&self.nodes[a.0].rel, &self.nodes[a.0].files[a.1].name).cmp(&(&self.nodes[b.0].rel, &self.nodes[b.0].files[b.1].name)));
        let m = all.len().min(n);
        (0..m).map(|k| all[(2 * k + 1) * all.len() / (2 * m)]).map(|(d, f)| self.path(d, f)).collect()
    }

    /// Tout ce qui se regarde dedans : l'aperçu les fait toutes défiler.
    fn photos(&self, i: usize, deep: bool, raws: bool) -> Vec<Shot> {
        let (mut all, mut stack) = (Vec::new(), vec![i]);
        while let Some(d) = stack.pop() {
            let n = &self.nodes[d];
            if n.safe.is_some() {
                continue;
            }
            all.extend(n.files.iter().enumerate().filter(|(_, r)| { let k = diskorg::kind_code(&r.name); diskorg::is_media(k) && (!raws || k == 0) }).map(|(f, r)| (&n.rel, &r.name, d, f)));
            if deep {
                stack.extend(&n.kids);
            }
        }
        all.sort();
        all.into_iter().map(|(rel, name, d, f)| Shot { path: self.path(d, f), rel: diskorg::join_rel(rel, name), bytes: self.nodes[d].files[f].size, lock: self.nodes[d].lock }).collect()
    }

    /// Dossiers d'un shooting où il y a des RAW à supprimer : pas dans ses retouches, ni dans un cache.
    fn raw_dirs(&self, i: usize) -> Vec<usize> {
        let (mut out, mut stack) = (Vec::new(), vec![i]);
        while let Some(d) = stack.pop() {
            let n = &self.nodes[d];
            if n.lock.is_some() || n.safe.is_some() {
                continue;
            }
            if n.files.iter().any(|f| is_raw(&f.name)) {
                out.push(d);
            }
            stack.extend(&n.kids);
        }
        out.sort();
        out
    }

    fn bruts(&self, i: usize) -> Option<Bruts> {
        if !self.nodes[i].shoot || self.nodes[i].lock.is_some() {
            return None;
        }
        let mut b = Bruts::default();
        for d in self.raw_dirs(i) {
            for f in self.nodes[d].files.iter().filter(|f| is_raw(&f.name)) {
                b.raws += 1;
                b.bytes += f.size;
            }
        }
        // Les retouches d'un shooting pas encore rangé par nom sont dans PHOTOS RETOUCHEES.
        let apart = projects::export_dir(&diskorg::abs(&self.root, &self.nodes[i].rel));
        let apart = apart.strip_prefix(&self.root).ok().map(|r| r.iter().map(|c| c.to_string_lossy()).collect::<Vec<_>>().join("/"));
        let (mut stack, mut seen) = (vec![i], HashSet::new());
        stack.extend(apart.and_then(|r| self.at.get(&r).copied()));
        while let Some(d) = stack.pop() {
            if !self.nodes[d].gone && seen.insert(d) {
                b.tifs += self.nodes[d].files.iter().filter(|f| ["tif", "tiff", "psd", "psb"].contains(&diskorg::ext_of(&f.name).as_str())).count();
                stack.extend(&self.nodes[d].kids);
            }
        }
        (b.raws > 0).then_some(b)
    }

    fn dir_row(&self, i: usize) -> Row {
        let n = &self.nodes[i];
        Row { what: What::Dir, rel: n.rel.clone(), bytes: n.bytes, files: n.count, photos: n.photos, newest: n.newest, kinds: n.kinds, lock: n.lock, open: if n.lock.is_some() { None } else { n.open }, safe: n.safe, note: n.note, bruts: self.bruts(i), dirs: n.kids.iter().filter(|&&k| self.nodes[k].count > 0).count(), samples: self.samples(i, true, false, 4) }
    }

    fn file_row(&self, i: usize, f: usize) -> Row {
        let (n, r) = (&self.nodes[i], &self.nodes[i].files[f]);
        let k = diskorg::kind_code(&r.name);
        let mut kinds = [0; 4];
        kinds[k.min(3) as usize] = r.size;
        Row {
            what: What::File, rel: diskorg::join_rel(&n.rel, &r.name), bytes: r.size, files: 1, photos: (k < 2) as usize, newest: r.at, kinds,
            lock: n.lock.or(locked_file(&r.name).then_some("Catalogue ou séance d'un logiciel")), open: None,
            safe: n.safe.or((unfinished(&r.name) && r.at > 0 && projects::now().saturating_sub(r.at) > 2 * DAY).then_some("Téléchargement jamais fini")),
            note: None, bruts: None, dirs: 0, samples: if diskorg::is_media(k) { vec![self.path(i, f)] } else { vec![] },
        }
    }

    fn raws_row(&self, i: usize) -> Row {
        let n = &self.nodes[i];
        let raw: Vec<&FRec> = n.files.iter().filter(|f| is_raw(&f.name)).collect();
        let bytes = raw.iter().map(|f| f.size).sum();
        Row { what: What::Raws, rel: n.rel.clone(), bytes, files: raw.len(), photos: raw.len(), newest: raw.iter().map(|f| f.at).max().unwrap_or(0), kinds: [bytes, 0, 0, 0], lock: n.lock, open: None, safe: None, note: None, bruts: None, dirs: 0, samples: self.samples(i, false, true, 4) }
    }

    fn here_row(&self, i: usize) -> Row {
        let n = &self.nodes[i];
        let mut r = Row { what: What::Ici, rel: n.rel.clone(), bytes: 0, files: 0, photos: 0, newest: 0, kinds: [0; 4], lock: n.lock, open: Some("Ouvrez pour choisir dedans"), safe: None, note: None, bruts: None, dirs: 0, samples: self.samples(i, false, false, 4) };
        for (f, k) in n.files.iter().map(|f| (f, diskorg::kind_code(&f.name))).filter(|x| diskorg::is_media(x.1)) {
            r.bytes += f.size;
            r.files += 1;
            r.photos += (k < 2) as usize;
            r.newest = r.newest.max(f.at);
            r.kinds[k.min(3) as usize] += f.size;
        }
        r
    }

    /// Ce qu'il y a dans un dossier : ses sous-dossiers, ses RAW ensemble, ses autres fichiers.
    fn view(&self, rel: &str) -> Result<View, String> {
        let i = self.node(rel)?;
        let n = &self.nodes[i];
        let grouped = n.files.iter().filter(|f| is_raw(&f.name)).count() > 1;
        // Des centaines de photos posées là : une seule ligne, qui les ouvre toutes.
        let medias = n.files.iter().filter(|f| diskorg::is_media(diskorg::kind_code(&f.name))).count();
        let (here, plain) = (self.here_row(i), n.files.iter().any(|f| diskorg::is_media(diskorg::kind_code(&f.name)) && !is_raw(&f.name)));
        let heap = medias > 1 && plain;
        // Les réglages (XMP) vont avec leurs photos : pas une ligne chacun.
        let side = |n: &str| medias > 0 && diskorg::SIDECAR_EXT.iter().any(|e| diskorg::fold(n).ends_with(e));
        // Triés avant de chercher les vignettes : seules les lignes montrées en ont besoin.
        let mut l: Vec<(u64, usize, Option<usize>)> = n.kids.iter().filter(|k| self.nodes[**k].count > 0).map(|&k| (self.nodes[k].bytes, k, None)).collect();
        l.extend(n.files.iter().enumerate().filter(|(_, f)| !(grouped && is_raw(&f.name) || heap && diskorg::is_media(diskorg::kind_code(&f.name)) || side(&f.name))).map(|(f, r)| (r.size, i, Some(f))));
        l.sort_by_key(|x| std::cmp::Reverse(x.0));
        let more = l.len().saturating_sub(MAX_ROWS);
        let more_bytes = l.iter().skip(MAX_ROWS).map(|x| x.0).sum();
        let mut rows: Vec<Row> = l.iter().take(MAX_ROWS).map(|&(_, d, f)| f.map_or_else(|| self.dir_row(d), |f| self.file_row(d, f))).collect();
        let loose = n.files.iter().map(|f| f.size).sum();
        if heap {
            rows.push(here);
        }
        if grouped {
            rows.push(self.raws_row(i));
        }
        rows.sort_by_key(|r| std::cmp::Reverse(r.bytes));
        Ok(View { rel: rel.into(), bytes: n.bytes, files: n.count, rows, loose, more, more_bytes })
    }

    fn lists(&self, months: u32, now: u64) -> Lists {
        let cutoff = now.saturating_sub(months as u64 * 30 * DAY + months as u64 * DAY / 2);
        let (mut old, mut big, mut safe) = (Vec::new(), Vec::new(), Vec::new());
        // (nœud, encore à chercher des oubliés dedans)
        let mut stack = vec![(0usize, true)];
        while let Some((i, seek)) = stack.pop() {
            let n = &self.nodes[i];
            if n.count == 0 || n.lock.is_some() {
                continue;
            }
            if n.safe.is_some() {
                safe.push((n.bytes, What::Dir, i, 0));
                continue;
            }
            let is_old = n.newest > 0 && n.newest < cutoff;
            let mut seek = seek;
            if seek && i != 0 && is_old && n.open.is_none() && (n.shoot || !n.files.is_empty()) {
                seek = false;
                if n.bytes >= MIN_OLD {
                    old.push((n.bytes, What::Dir, i, 0));
                }
            }
            let (mut raw, mut raw_at) = (0, 0);
            for (f, r) in n.files.iter().enumerate() {
                if locked_file(&r.name) {
                    continue;
                }
                if r.size >= MIN_BIG {
                    big.push((r.size, What::File, i, f));
                }
                if unfinished(&r.name) && r.at > 0 && now.saturating_sub(r.at) > 2 * DAY {
                    safe.push((r.size, What::File, i, f));
                } else if is_raw(&r.name) {
                    raw += r.size;
                    raw_at = raw_at.max(r.at);
                } else if seek && r.size >= MIN_LOOSE && r.at > 0 && r.at < cutoff {
                    old.push((r.size, What::File, i, f));
                }
            }
            // Les RAW d'un shooting dont les retouches sont restées dedans.
            if seek && raw >= MIN_OLD && raw_at > 0 && raw_at < cutoff {
                old.push((raw, What::Raws, i, 0));
            }
            stack.extend(n.kids.iter().map(|&k| (k, seek)));
        }
        let pack = |mut v: Vec<(u64, What, usize, usize)>, max: usize| -> List {
            v.sort_by_key(|x| std::cmp::Reverse(x.0));
            List {
                total: v.len(),
                bytes: v.iter().map(|x| x.0).sum(),
                rows: v.iter().take(max).map(|&(_, w, i, f)| match w { What::Dir => self.dir_row(i), What::File => self.file_row(i, f), What::Raws => self.raws_row(i), What::Ici => self.here_row(i), What::Bruts => self.dir_row(i) }).collect(),
            }
        };
        Lists { old: pack(old, MAX_ROWS), big: pack(big, MAX_ROWS), safe: pack(safe, 5000) }
    }

    /// Retire de la carte ce qui vient de partir.
    fn drop_item(&mut self, it: &Item) {
        match it.what {
            What::Dir => {
                let Some(&i) = self.at.get(&it.rel) else { return };
                if let Some(&p) = self.at.get(diskorg::parent_rel(&it.rel)) {
                    self.nodes[p].kids.retain(|k| *k != i);
                }
                let mut stack = vec![i];
                while let Some(d) = stack.pop() {
                    self.nodes[d].gone = true;
                    stack.extend(std::mem::take(&mut self.nodes[d].kids));
                }
            }
            What::File => {
                if let Some(&p) = self.at.get(diskorg::parent_rel(&it.rel)) {
                    let gone = alone(&self.nodes[p], diskorg::last_comp(&it.rel));
                    self.nodes[p].files.retain(|f| !gone.contains(&f.name));
                }
            }
            What::Raws => {
                if let Some(&i) = self.at.get(&it.rel) {
                    self.nodes[i].files.retain(|f| !is_raw(&f.name));
                }
            }
            What::Bruts => {
                let Some(&i) = self.at.get(&it.rel) else { return };
                for d in self.raw_dirs(i) {
                    self.nodes[d].files.retain(|f| !is_raw(&f.name));
                }
            }
            What::Ici => {}
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub rel: String,
    pub bytes: u64,
    pub files: usize,
    pub rows: Vec<Row>,
    /// Octets des fichiers posés directement dans ce dossier.
    pub loose: u64,
    /// Lignes plus petites, non montrées.
    pub more: usize,
    pub more_bytes: u64,
}

#[derive(Serialize, Clone, Debug)]
pub struct List {
    pub rows: Vec<Row>,
    pub total: usize,
    pub bytes: u64,
}

#[derive(Serialize, Clone, Debug)]
pub struct Lists {
    pub old: List,
    pub big: List,
    pub safe: List,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub bytes: u64,
    pub files: usize,
    pub free: Option<u64>,
}

pub fn scan(app: Option<&AppHandle>, root: &Path, job: &str) -> Result<Report, String> {
    if !root.is_dir() {
        return Err(format!("Dossier introuvable : {}", root.display()));
    }
    let _work = diskorg::work_guard(root)?;
    diskorg::clear_cancel(job);
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let nodes = walk(root, "", projects::now(), job, &mut Prog::new(app, job));
    diskorg::clear_cancel(job);
    let nodes = nodes?;
    if nodes[0].count == 0 && nodes[0].open.is_some() {
        return Err("Ce dossier est illisible. Autorisez Sixtine Studio 8 à le lire, puis recommencez.".into());
    }
    let r = Report { bytes: nodes[0].bytes, files: nodes[0].count, free: fsops::free_space(root) };
    let at = nodes.iter().enumerate().map(|(i, n)| (n.rel.clone(), i)).collect();
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some(Scan { root: root.to_path_buf(), nodes, at });
    Ok(r)
}

fn with<T>(root: &Path, f: impl FnOnce(&mut Scan) -> Result<T, String>) -> Result<T, String> {
    let mut g = LAST.lock().unwrap_or_else(|e| e.into_inner());
    f(g.as_mut().filter(|s| s.root == root).ok_or("L'analyse n'est plus à jour : relancez-la.")?)
}

// ---------- corbeille ----------

#[derive(Deserialize, Clone, Debug)]
pub struct Item {
    pub what: What,
    pub rel: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct Skip {
    pub path: String,
    pub reason: String,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Trashed {
    /// Numéros (dans la demande) des éléments partis.
    pub done: Vec<usize>,
    pub files: usize,
    pub bytes: u64,
    pub skipped: Vec<Skip>,
    pub cancelled: bool,
}

/// RAW posés dans ce dossier, avec leurs réglages (XMP…) s'ils ne servent à rien d'autre.
fn raw_paths(dir: &Path, names: &[String]) -> Vec<PathBuf> {
    let stem = |n: &str| { let f = diskorg::fold(n); f.rsplit_once('.').map_or(f.clone(), |(s, _)| s.to_string()) };
    let side = |n: &str| { let f = diskorg::fold(n); diskorg::SIDECAR_EXT.iter().find_map(|e| f.strip_suffix(e).map(str::to_string)) };
    let raw: HashSet<String> = names.iter().filter(|n| is_raw(n)).flat_map(|n| [stem(n), diskorg::fold(n)]).collect();
    let others: HashSet<String> = names.iter().filter(|n| !is_raw(n) && side(n).is_none()).map(|n| stem(n)).collect();
    names.iter().filter(|n| is_raw(n) || side(n).is_some_and(|s| raw.contains(&s) && !others.contains(&s))).map(|n| dir.join(n)).collect()
}

/// Un fichier choisi seul : un RAW emmène ses réglages s'ils ne servent pas aussi à son JPEG.
fn alone(n: &Node, name: &str) -> Vec<String> {
    if !is_raw(name) {
        return vec![name.to_string()];
    }
    let others: Vec<String> = n.files.iter().filter(|f| f.name == name || !is_raw(&f.name)).map(|f| f.name.clone()).collect();
    let mut l: Vec<String> = raw_paths(Path::new(""), &others).iter().map(|p| p.to_string_lossy().into_owned()).collect();
    l.sort_by_key(|x| x != name);
    l
}

/// L'élément est-il toujours celui de l'analyse, et a-t-on le droit de le retirer ? Rend ce qui part.
fn check(s: &Scan, it: &Item, job: &str) -> Result<(Vec<PathBuf>, usize, u64), String> {
    let now = projects::now();
    let changed = || "a changé depuis l'analyse".to_string();
    let p = safe_abs(&s.root, &it.rel).ok_or("chemin refusé")?;
    match it.what {
        What::Dir => {
            let i = s.node(&it.rel)?;
            if !fs::symlink_metadata(&p).is_ok_and(|m| m.is_dir()) {
                return Err("introuvable (déjà déplacé ou supprimé)".into());
            }
            drives::check_off_limits(&[&p])?;
            let fresh = walk(&s.root, &it.rel, now, job, &mut Prog::new(None, job))?;
            let (a, b) = (&s.nodes[i], &fresh[0]);
            if let Some(w) = b.lock.or(if b.safe.is_some() { None } else { b.open }) {
                return Err(format!("gardé : {w}"));
            }
            if a.count != b.count || a.bytes != b.bytes || a.newest != b.newest {
                return Err(changed());
            }
            Ok((vec![p], b.count, b.bytes))
        }
        What::File => {
            let i = s.node(diskorg::parent_rel(&it.rel))?;
            let name = diskorg::last_comp(&it.rel);
            let f = s.nodes[i].files.iter().position(|f| f.name == name).ok_or_else(changed)?;
            if let Some(w) = s.file_row(i, f).lock {
                return Err(format!("gardé : {w}"));
            }
            let (f, md) = (&s.nodes[i].files[f], fs::symlink_metadata(&p).map_err(|_| "introuvable (déjà déplacé ou supprimé)")?);
            if !md.is_file() || md.len() != f.size || mtime(&md, now) != f.at {
                return Err(changed());
            }
            let with = alone(&s.nodes[i], name).into_iter().map(|x| p.with_file_name(x)).filter(|x| x.exists()).collect();
            Ok((with, 1, f.size))
        }
        What::Ici => Err("ouvrez-le pour choisir dedans".into()),
        What::Raws => raws_in(s, s.node(&it.rel)?),
        What::Bruts => {
            let i = s.node(&it.rel)?;
            if s.bruts(i).is_none() {
                return Err("pas de RAW à supprimer dans ce shooting".into());
            }
            let mut out = (Vec::new(), 0, 0);
            for d in s.raw_dirs(i) {
                let (p, n, b) = raws_in(s, d)?;
                out.0.extend(p);
                out.1 += n;
                out.2 += b;
            }
            Ok(out)
        }
    }
}

/// Les RAW posés dans un dossier de l'analyse, relus à l'instant.
fn raws_in(s: &Scan, i: usize) -> Result<(Vec<PathBuf>, usize, u64), String> {
    let changed = || "a changé depuis l'analyse".to_string();
    let n = &s.nodes[i];
    let p = safe_abs(&s.root, &n.rel).ok_or("chemin refusé")?;
    drives::check_off_limits(&[&p])?;
    if let Some(w) = n.lock {
        return Err(format!("gardé : {w}"));
    }
    let (mut names, mut sizes) = (Vec::new(), HashMap::new());
    for e in fs::read_dir(&p).map_err(|e| e.to_string())?.flatten() {
        let Ok(md) = e.metadata() else { continue };
        if md.is_file() {
            let name = e.file_name().to_string_lossy().into_owned();
            sizes.insert(name.clone(), md.len());
            names.push(name);
        }
    }
    names.retain(|n| !diskorg::junk(n) && !n.starts_with('.'));
    let old: Vec<&FRec> = n.files.iter().filter(|f| is_raw(&f.name)).collect();
    if old.is_empty() || names.iter().filter(|n| is_raw(n)).count() != old.len() || old.iter().any(|f| sizes.get(&f.name) != Some(&f.size)) {
        return Err(changed());
    }
    Ok((raw_paths(&p, &names), old.len(), old.iter().map(|f| f.size).sum()))
}

pub fn trash(app: Option<&AppHandle>, store: Option<&Path>, root: &Path, job: &str, items: &[Item]) -> Result<Trashed, String> {
    let _work = diskorg::work_guard(root)?;
    let _busy = diskorg::exclusive_guard(root, Duration::from_secs(5))?;
    let mut journal = store.and_then(|s| {
        let dir = s.join(diskorg::drive_key(root));
        fs::create_dir_all(&dir).ok()?;
        fs::OpenOptions::new().create(true).append(true).open(dir.join("menage.tsv")).ok()
    });
    let mut out = Trashed::default();
    let mut bin = corbeille::Bin::open(root)?;
    let mut prog = Prog::new(app, job);
    diskorg::clear_cancel(job);
    for (k, it) in items.iter().enumerate() {
        if diskorg::cancelled(job) {
            out.cancelled = true;
            break;
        }
        prog.emit("suppression", k, items.len(), &it.rel, true);
        let p = diskorg::abs(root, &it.rel).to_string_lossy().into_owned();
        match with(root, |s| check(s, it, job)) {
            Err(e) if e == STOPPED => {
                out.cancelled = true;
                break;
            }
            Err(reason) => out.skipped.push(Skip { path: p, reason }),
            Ok((paths, files, bytes)) => {
                let (gone, err) = bin.put(&paths, files, bytes);
                if gone.len() == paths.len() {
                    out.done.push(k);
                    out.files += files;
                    out.bytes += bytes;
                    with(root, |s| { s.drop_item(it); Ok(()) })?;
                } else {
                    // Une partie est partie (800 RAW sauf un, ouvert ailleurs) : elle compte.
                    out.files += bin.moved.0;
                    out.bytes += bin.moved.1;
                    let some = if gone.is_empty() { String::new() } else { format!("{} sur {} enlevés, le reste est ", gone.len(), paths.len()) };
                    out.skipped.push(Skip { path: p, reason: format!("{some}impossible à enlever : {}", err.unwrap_or_default()) });
                }
                if let Some(j) = journal.as_mut() {
                    for g in &gone {
                        let _ = writeln!(j, "{}\t{}", projects::now(), g.display());
                    }
                }
            }
        }
    }
    diskorg::clear_cancel(job);
    let _ = with(root, |s| {
        // Ce qui était retenu par une retouche partie ailleurs reste retenu jusqu'à la prochaine analyse.
        total(&mut s.nodes);
        Ok(())
    });
    Ok(out)
}

// ---------- commandes ----------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// Lit un disque ou un dossier (rien n'est modifié). Suivi : « dedupe-progress ».
#[tauri::command]
pub async fn menage_scan(app: AppHandle, root: String, job: String) -> Result<Report, String> {
    diskorg::refuse_system(Path::new(&root))?;
    blocking(move || scan(Some(&app), Path::new(&root), &job)).await
}

#[tauri::command]
pub async fn menage_dir(root: String, rel: String) -> Result<View, String> {
    blocking(move || with(Path::new(&root), |s| s.view(&rel))).await
}

/// Dossiers oubliés depuis `months` mois, gros fichiers, caches.
#[tauri::command]
pub async fn menage_lists(root: String, months: u32) -> Result<Lists, String> {
    blocking(move || with(Path::new(&root), |s| Ok(s.lists(months, projects::now())))).await
}

/// Quarante photos réparties dans un dossier, pour voir qui est dessus.
#[tauri::command]
pub async fn menage_samples(root: String, item: Item) -> Result<Vec<String>, String> {
    blocking(move || with(Path::new(&root), |s| Ok(s.samples(s.node(&item.rel)?, item.what == What::Dir, item.what == What::Raws, 40)))).await
}

/// Toutes les photos et vidéos d'un élément, dans l'ordre des dossiers et des noms.
#[tauri::command]
pub async fn menage_photos(root: String, item: Item) -> Result<Vec<Shot>, String> {
    blocking(move || with(Path::new(&root), |s| Ok(s.photos(s.node(&item.rel)?, item.what == What::Dir, item.what == What::Raws)))).await
}

/// Met les éléments choisis de côté, après les avoir relus.
#[tauri::command]
pub async fn menage_trash(app: AppHandle, root: String, job: String, items: Vec<Item>) -> Result<Trashed, String> {
    diskorg::refuse_system(Path::new(&root))?;
    let store = diskorg::store(&app).ok();
    blocking(move || trash(Some(&app), store.as_deref(), Path::new(&root), &job, &items)).await
}

/// Ce qui est de côté sur ce disque, pas encore supprimé.
#[tauri::command]
pub async fn menage_kept(root: String) -> Result<Kept, String> {
    blocking(move || Ok(corbeille::kept(Path::new(&root)))).await
}

/// « Annuler » : remet à sa place ce qui est parti la dernière fois.
#[tauri::command]
pub async fn menage_undo(root: String) -> Result<Trashed, String> {
    blocking(move || {
        let root = Path::new(&root);
        let _work = diskorg::work_guard(root)?;
        let _busy = diskorg::exclusive_guard(root, Duration::from_secs(5))?;
        corbeille::undo(root)
    }).await
}

/// Efface pour de bon ce qui est de côté (confirmé à l'écran). Rend la place libérée.
#[tauri::command]
pub async fn menage_empty(app: AppHandle, root: String, job: String) -> Result<Kept, String> {
    diskorg::refuse_system(Path::new(&root))?;
    blocking(move || {
        let root = Path::new(&root);
        let _work = diskorg::work_guard(root)?;
        let _busy = diskorg::exclusive_guard(root, Duration::from_secs(5))?;
        let mut prog = Prog::new(Some(&app), &job);
        diskorg::clear_cancel(&job);
        let r = corbeille::empty(root, &mut |d, n| { prog.emit("suppression", d, n, "", false); !diskorg::cancelled(&job) });
        diskorg::clear_cancel(&job);
        r
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    const YEAR: u64 = 365 * DAY;
    static ONE: Mutex<()> = Mutex::new(());

    fn disk(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("s8-menage-{tag}-{}", std::process::id())).join("disque");
        let _ = fs::remove_dir_all(d.parent().unwrap());
        fs::create_dir_all(&d).unwrap();
        d
    }
    /// Fichier creux de `mib` Mio, vieux de `years` ans.
    fn put(root: &Path, rel: &str, mib: u64, years: u64) {
        let p = diskorg::abs(root, rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        let f = fs::File::create(&p).unwrap();
        f.set_len(mib * MIB + 1).unwrap();
        f.set_modified(UNIX_EPOCH + Duration::from_millis(projects::now() - years * YEAR)).unwrap();
    }
    fn it(what: What, rel: &str) -> Item {
        Item { what, rel: rel.into() }
    }
    fn names(l: &List) -> Vec<(What, &str)> {
        let mut v: Vec<_> = l.rows.iter().map(|r| (r.what, r.rel.as_str())).collect();
        v.sort_by_key(|x| x.1);
        v
    }

    fn sample_disk(tag: &str) -> PathBuf {
        let d = disk(tag);
        put(&d, "PHOTOS/CLIENTS/Awa/DSC_1.NEF", 30, 3);
        put(&d, "PHOTOS/CLIENTS/Awa/DSC_1.xmp", 0, 3);
        put(&d, "PHOTOS/CLIENTS/Koffi/DSC_2.NEF", 30, 0);
        // Vieux, mais les retouches sont restées dedans.
        put(&d, "WEDDING/Sarah/DSC_3.NEF", 30, 2);
        put(&d, "WEDDING/Sarah/DSC_4.NEF", 30, 2);
        put(&d, "WEDDING/Sarah/DSC_4.xmp", 0, 2);
        put(&d, "WEDDING/Sarah/DSC_4.jpg", 1, 2);
        put(&d, "WEDDING/Sarah/RETOUCHES/DSC_3.jpg", 60, 2);
        put(&d, "Vrac/film.mov", 400, 0);
        put(&d, "Vrac/installeur.dmg", 80, 2);
        put(&d, "Vrac/gros.zip.crdownload", 5, 1);
        put(&d, "Seance/CaptureOne/Cache/Proxies/a.cop", 40, 2);
        put(&d, "Seance/a.NEF", 1, 0);
        put(&d, "Lightroom/cat.lrcat", 90, 4);
        d
    }

    #[test]
    fn forgotten_big_and_rebuilt_files_are_found() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let d = sample_disk("listes");
        let r = scan(None, &d, "").unwrap();
        assert_eq!(r.files, 14);
        let l = with(&d, |s| Ok(s.lists(12, projects::now()))).unwrap();
        assert_eq!(names(&l.old), [(What::Dir, "PHOTOS/CLIENTS/Awa"), (What::File, "Vrac/installeur.dmg"), (What::Raws, "WEDDING/Sarah")]);
        assert_eq!(names(&l.big), [(What::File, "Vrac/film.mov")]);
        assert_eq!(names(&l.safe), [(What::Dir, "Seance/CaptureOne/Cache"), (What::File, "Vrac/gros.zip.crdownload")]);
        // La carte : le dossier avec des retouches ne part pas en entier, les retouches sont gardées.
        let v = with(&d, |s| s.view("WEDDING")).unwrap();
        assert!(v.rows[0].open.is_some() && v.rows[0].lock.is_none());
        let v = with(&d, |s| s.view("WEDDING/Sarah")).unwrap();
        assert!(v.rows.iter().any(|r| r.rel.ends_with("RETOUCHES") && r.lock.is_some()));
        assert!(v.rows.iter().any(|r| r.what == What::Raws && r.files == 2 && r.samples.len() == 2));
        let v = with(&d, |s| s.view("")).unwrap();
        assert!(v.rows.iter().find(|r| r.rel == "PHOTOS").unwrap().open.is_some());
        assert!(v.rows.iter().find(|r| r.rel == "Lightroom").unwrap().open.is_some());
        // Rangées du plus gros au plus petit, et le compte y est.
        assert!(v.rows.windows(2).all(|w| w[0].bytes >= w[1].bytes));
        assert_eq!(v.rows.iter().map(|r| r.bytes).sum::<u64>(), r.bytes);
    }

    /// L'aperçu montre tout, et une photo choisie part seule, avec ses réglages.
    #[test]
    fn every_photo_shows_and_one_can_leave_alone() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let d = disk("apercu");
        for i in 0..60 {
            put(&d, &format!("Awa/IMG_{i:03}.NEF"), 1, 0);
        }
        put(&d, "Awa/IMG_000.xmp", 0, 0);
        put(&d, "Awa/IMG_001.xmp", 0, 0);
        put(&d, "Awa/IMG_001.jpg", 1, 0);
        put(&d, "Awa/devis.pdf", 1, 0);
        put(&d, "Awa/DOT/IMG_900.jpg", 1, 0);
        put(&d, "Awa/RETOUCHES/IMG_000.jpg", 1, 0);
        scan(None, &d, "").unwrap();
        let see = |what: What| with(&d, |s| Ok(s.photos(s.node("Awa")?, what == What::Dir, what == What::Raws))).unwrap();
        assert_eq!([see(What::Dir).len(), see(What::Ici).len(), see(What::Raws).len()], [63, 61, 60]);
        assert!(see(What::Dir).iter().all(|x| x.lock.is_some() == x.rel.contains("RETOUCHES")));
        // Une ligne pour les photos posées là, une pour les RAW, le devis à part, et les deux dossiers.
        let v = with(&d, |s| s.view("Awa")).unwrap();
        let mut w: Vec<_> = v.rows.iter().map(|r| (r.what, r.files)).collect();
        w.sort_by_key(|x| x.0 as u8);
        assert_eq!(w, [(What::Dir, 1), (What::Dir, 1), (What::File, 1), (What::Raws, 60), (What::Ici, 61)]);
        assert_eq!(v.loose, v.bytes - v.rows.iter().filter(|r| r.what == What::Dir).map(|r| r.bytes).sum::<u64>());
        assert!(v.rows.iter().filter(|r| r.what == What::Dir).all(|r| r.dirs == 0));
        let t = trash(None, None, &d, "", &[it(What::File, "Awa/IMG_000.NEF"), it(What::File, "Awa/IMG_001.NEF"), it(What::File, "Awa/RETOUCHES/IMG_000.jpg"), it(What::Ici, "Awa")]).unwrap();
        assert_eq!((t.done, t.files), (vec![0, 1], 2));
        let on = |p: &str| d.join("Awa").join(p).exists();
        assert!(!on("IMG_000.NEF") && !on("IMG_000.xmp"), "les réglages suivent leur RAW");
        assert!(!on("IMG_001.NEF") && on("IMG_001.xmp") && on("IMG_001.jpg"), "le JPEG garde les siens");
        assert!(on("RETOUCHES/IMG_000.jpg"));
        assert_eq!(see(What::Dir).len(), 61);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn nothing_kept_or_changed_can_leave() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let d = sample_disk("garde");
        scan(None, &d, "").unwrap();
        let no = |i: Item| with(&d, |s| check(s, &i, "")).unwrap_err();
        assert!(no(it(What::Dir, "WEDDING/Sarah")).starts_with("gardé"));
        assert!(no(it(What::Dir, "WEDDING/Sarah/RETOUCHES")).starts_with("gardé"));
        assert!(no(it(What::File, "WEDDING/Sarah/RETOUCHES/DSC_3.jpg")).starts_with("gardé"));
        assert!(no(it(What::File, "Lightroom/cat.lrcat")).starts_with("gardé"));
        assert!(no(it(What::Dir, "PHOTOS")).starts_with("gardé"));
        assert!(no(it(What::Dir, "PHOTOS/CLIENTS")).starts_with("gardé"));
        no(it(What::Dir, ""));
        no(it(What::Dir, "../ailleurs"));
        // Les RAW partent avec leurs réglages ; un XMP qui sert aussi au JPEG reste.
        let (paths, n, _) = with(&d, |s| check(s, &it(What::Raws, "WEDDING/Sarah"), "")).unwrap();
        assert_eq!((paths.len(), n), (2, 2));
        let (paths, ..) = with(&d, |s| check(s, &it(What::Dir, "PHOTOS/CLIENTS/Awa"), "")).unwrap();
        assert_eq!(paths.len(), 1);
        // Une photo ajoutée, ou des retouches arrivées depuis : le dossier reste.
        put(&d, "PHOTOS/CLIENTS/Awa/DSC_9.NEF", 1, 0);
        assert!(no(it(What::Dir, "PHOTOS/CLIENTS/Awa")).contains("changé"));
        put(&d, "Vrac/film.mov", 401, 0);
        assert!(no(it(What::File, "Vrac/film.mov")).contains("changé"));
        put(&d, "WEDDING/Sarah/DSC_5.NEF", 1, 0);
        assert!(no(it(What::Raws, "WEDDING/Sarah")).contains("changé"));
        // Une seule analyse à la fois : un autre disque demande de relancer.
        assert!(with(Path::new("/ailleurs"), |s| s.view("")).is_err());
    }

    #[test]
    fn chosen_things_go_to_the_trash_and_the_rest_stays() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let d = sample_disk("corbeille");
        scan(None, &d, "").unwrap();
        let store = d.parent().unwrap().join("reglages");
        let r = trash(None, Some(&store), &d, "", &[it(What::Dir, "PHOTOS/CLIENTS/Awa"), it(What::Dir, "WEDDING/Sarah"), it(What::Raws, "WEDDING/Sarah"), it(What::File, "Vrac/installeur.dmg")]).unwrap();
        assert_eq!(r.done, [0, 2, 3], "{:?}", r.skipped);
        assert_eq!((r.skipped.len(), r.files), (1, 5));
        let there = |p: &str| diskorg::abs(&d, p).exists();
        assert!(!there("PHOTOS/CLIENTS/Awa") && !there("WEDDING/Sarah/DSC_3.NEF") && !there("Vrac/installeur.dmg"));
        assert!(there("PHOTOS/CLIENTS/Koffi/DSC_2.NEF") && there("WEDDING/Sarah/DSC_4.jpg") && there("WEDDING/Sarah/DSC_4.xmp") && there("WEDDING/Sarah/RETOUCHES/DSC_3.jpg"));
        let log = fs::read_to_string(store.join(diskorg::drive_key(&d)).join("menage.tsv")).unwrap();
        assert_eq!(log.lines().count(), 4);
        // La carte est à jour sans relancer l'analyse.
        assert_eq!(with(&d, |s| s.view("")).unwrap().files, 9);
        // De côté : ni perdu, ni compté par l'analyse suivante.
        let k = corbeille::kept(&d);
        assert_eq!((k.files, k.bytes, k.times), (5, r.bytes, 1));
        assert_eq!(scan(None, &d, "").unwrap().files, 9);
        // Annuler : tout revient, sans rien écraser.
        put(&d, "Vrac/installeur.dmg", 1, 0);
        let u = corbeille::undo(&d).unwrap();
        assert_eq!((u.files, u.skipped.len()), (4, 1), "{:?}", u.skipped);
        assert!(there("PHOTOS/CLIENTS/Awa/DSC_1.xmp") && there("WEDDING/Sarah/DSC_3.NEF"));
        assert_eq!(fs::metadata(diskorg::abs(&d, "Vrac/installeur.dmg")).unwrap().len(), MIB + 1);
        // Ce qui n'a pas pu revenir est toujours de côté, et rien d'autre n'est effacé.
        assert_eq!(corbeille::kept(&d).files, 1);
        assert_eq!(corbeille::empty(&d, &mut |_, _| true).unwrap().files, 1);
        assert_eq!(corbeille::kept(&d).files, 0);
        assert!(there("PHOTOS/CLIENTS/Awa/DSC_1.NEF") && there("Vrac/installeur.dmg"));
    }

    #[test]
    fn raws_can_go_and_the_tifs_stay() {
        let d = disk("bruts");
        drives::tests::register_named(&d, "baladeur");
        let s = "CLIENTS/Awa/PHOTOS/Shooting 1";
        for f in ["RAW/DSC_1.NEF", "RAW/DSC_1.xmp", "RAW/DOT/DSC_2.NEF", "SELECTION/DSC_1.NEF", "TIF/DSC_1.tif", "JPEG/DSC_1.jpg"] {
            put(&d, &format!("{s}/{f}"), 2, 0);
        }
        put(&d, "CLIENTS/Lyne/PHOTOS/Shooting 1/RAW/DSC_9.NEF", 2, 0);
        put(&d, "CLIENTS/Lyne/VIDEOS/Tournage 1/EXPORTS/film.mp4", 2, 0);
        put(&d, "PHOTOS RETOUCHEES - PAS CONCERNÉ/stella/DSC_3.jpg", 2, 0);
        scan(None, &d, "").unwrap();
        let row = |rel: &str| with(&d, |s| { let i = s.node(rel)?; Ok(s.dir_row(i)) }).unwrap();
        let b = row(s).bruts.unwrap();
        assert_eq!((b.raws, b.tifs), (3, 1));
        assert_eq!(row("CLIENTS/Lyne/PHOTOS/Shooting 1").bruts.unwrap().tifs, 0, "pas de TIF : on prévient avant");
        assert!(row("CLIENTS/Awa").bruts.is_none());
        // Les retouches et ce qui est marqué ne partent jamais.
        for r in [&format!("{s}/JPEG"), &format!("{s}/TIF"), "CLIENTS/Lyne/VIDEOS/Tournage 1/EXPORTS", "PHOTOS RETOUCHEES - PAS CONCERNÉ"] {
            assert!(row(r).lock.is_some(), "{r}");
        }
        let out = trash(None, None, &d, "", &[it(What::Bruts, s), it(What::Dir, "PHOTOS RETOUCHEES - PAS CONCERNÉ"), it(What::Dir, &format!("{s}/TIF"))]).unwrap();
        assert_eq!((out.skipped.len(), ["RAW/DSC_1.NEF", "RAW/DOT/DSC_2.NEF", "SELECTION/DSC_1.NEF"].iter().filter(|f| d.join(s).join(f).exists()).count()), (2, 0));
        assert!(d.join(s).join("TIF/DSC_1.tif").is_file() && d.join(s).join("JPEG/DSC_1.jpg").is_file() && d.join("PHOTOS RETOUCHEES - PAS CONCERNÉ/stella/DSC_3.jpg").is_file());
        assert!(row(s).bruts.is_none());
        let _ = fs::remove_dir_all(d.parent().unwrap());
    }

    #[test]
    fn the_map_follows_what_left() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let d = sample_disk("suite");
        scan(None, &d, "").unwrap();
        with(&d, |s| {
            let before = s.view("")?.bytes;
            s.drop_item(&it(What::Dir, "PHOTOS/CLIENTS/Awa"));
            s.drop_item(&it(What::Raws, "WEDDING/Sarah"));
            s.drop_item(&it(What::File, "Vrac/film.mov"));
            total(&mut s.nodes);
            assert_eq!(before - s.view("")?.bytes, 490 * MIB + 5);
            assert!(s.view("PHOTOS/CLIENTS/Awa").is_err());
            assert!(s.lists(12, projects::now()).big.rows.is_empty());
            Ok(())
        }).unwrap();
    }
}

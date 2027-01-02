//! Disques reconnus par Sixtine Studio 8. Chaque disque porte sa fiche dans
//! `.planche/disque.json` : n'importe quel ordinateur avec Sixtine Studio 8 le reconnaît.

use crate::files::sanitize;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const MARKER_DIR: &str = ".planche";
pub const MARKER: &str = "disque.json";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub key: String,
    pub folder: String,
    pub prefix: String,
}

impl Layout {
    /// Type de projet du disque ; un type ajouté après l'enregistrement du disque (Événement)
    /// prend son dossier par défaut.
    pub fn category(&self, key: &str) -> Option<Category> {
        self.categories.iter().find(|c| c.key == key).cloned()
            .or_else(|| Layout::default().categories.into_iter().find(|c| c.key == key))
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Layout {
    pub photos: String,
    pub videos: String,
    pub categories: Vec<Category>,
    /// Ancien réglage (lu pour compatibilité) : la logique suit `tree`.
    pub weekly: bool,
    /// Arborescence sous l'année : "jour" (Décembre/Awa - 12 décembre : par client et date),
    /// "semaine" (12 - Décembre/Semaine 3 - …/Awa) ou "mois" (12 - Décembre/Awa). Depuis la version 5 :
    /// "nom" (CLIENTS/Awa/PHOTOS/Shooting 1 : par ordre alphabétique, sans année ni mois).
    pub tree: String,
    /// Photos et rushes directement dans le dossier du projet : `photo_subdirs` / `video_subdirs`
    /// ne listent alors que les dossiers créés en plus (02_SELECTION…). Faux (ancienne
    /// disposition) : les fichiers vont dans le premier sous-dossier (01_RAW / 01_RUSHES).
    pub raw_in_root: bool,
    /// Version de la fiche : en dessous de LAYOUT_VERSION, elle est mise à jour à la lecture.
    #[serde(default)]
    pub version: u32,
    pub placeholders: u32,
    pub photo_subdirs: Vec<String>,
    pub video_subdirs: Vec<String>,
    /// Dossier, à la racine du disque, des photos retouchées et exportées. Jamais dans le dossier
    /// des photos brutes : le photographe supprime celui-ci sans regarder quand le projet est fini.
    pub photo_exports: String,
    /// Même chose pour les vidéos finales.
    pub video_exports: String,
}

impl Default for Layout {
    /// Un disque neuf est rangé par nom. Les essais d'avant la version 5 décrivent le rangement par date.
    fn default() -> Self {
        if cfg!(test) { Self::by_date() } else { Self::by_names() }
    }
}

impl Layout {
    /// CLIENTS/Awa/PHOTOS/Shooting 1/{RAW, SELECTION, TIF, JPEG} ; CLIENTS/Awa/VIDEOS/Tournage 1/{RUSHES, MONTAGE, EXPORTS}.
    pub fn by_names() -> Self {
        let mut l = Self::by_date();
        l.to_names();
        l
    }

    /// Les noms de dossiers choisis par le photographe restent ; PERSO devient MODELES.
    fn to_names(&mut self) {
        let list = |v: &[&str]| v.iter().map(|s| s.to_string()).collect();
        self.tree = "nom".into();
        self.weekly = false;
        self.placeholders = 0;
        self.raw_in_root = false;
        self.photo_subdirs = list(&["RAW", "SELECTION", TIF, JPEG]);
        self.video_subdirs = list(&["RUSHES", "MONTAGE", "EXPORTS"]);
        for c in self.categories.iter_mut().filter(|c| c.key == "perso" && c.folder == "PERSO") {
            c.folder = "MODELES".into();
        }
    }

    /// Le rangement par date que ce disque suivait avant, pour reconnaître ce qui n'est pas encore rangé par nom.
    pub fn before_names(&self) -> Self {
        let mut l = Layout { tree: "jour".into(), raw_in_root: true, photo_subdirs: default_photo_subdirs(), video_subdirs: default_video_subdirs(), ..self.clone() };
        for c in l.categories.iter_mut().filter(|c| c.key == "perso" && c.folder == "MODELES") {
            c.folder = "PERSO".into();
        }
        l
    }

    fn by_date() -> Self {
        let cat = |k: &str, f: &str, p: &str| Category { key: k.into(), folder: f.into(), prefix: p.into() };
        Layout {
            photos: "PHOTOS".into(),
            videos: "VIDEOS".into(),
            categories: vec![
                cat("perso", "PERSO", "Projet"),
                cat("client", "CLIENTS", "Client"),
                cat("mariage", "MARIAGES", "Mariage"),
                cat("evenement", "EVENEMENTS", "Evenement"),
            ],
            weekly: false,
            tree: "jour".into(),
            raw_in_root: true,
            version: LAYOUT_VERSION,
            placeholders: 0,
            photo_subdirs: default_photo_subdirs(),
            video_subdirs: default_video_subdirs(),
            photo_exports: "PHOTOS RETOUCHEES".into(),
            video_exports: "VIDEOS EXPORTEES".into(),
        }
    }
}

/// Dossiers des retouches dans un shooting rangé par nom.
pub const TIF: &str = "TIF";
pub const JPEG: &str = "JPEG";

fn default_photo_subdirs() -> Vec<String> {
    vec!["02_SELECTION".into()]
}

fn default_video_subdirs() -> Vec<String> {
    vec!["02_MONTAGE".into(), "03_ASSETS".into()]
}

/// « 03_A_RETOUCHER », « A retoucher », « Retouche à faire » : redondant avec la sélection.
fn is_to_retouch(name: &str) -> bool {
    let f: String = crate::shoots::fold(name).chars().filter(char::is_ascii_alphanumeric).collect();
    f.contains("aretoucher") || f.contains("retoucheafaire")
}

/// « 04_LIVRAISON », « 03_EXPORT », « Retouches », « Final » : ces fichiers vont dans le dossier à
/// part (PHOTOS RETOUCHEES, VIDEOS EXPORTEES), plus jamais dans le projet.
pub fn is_export_subdir(name: &str) -> bool {
    let f: String = crate::shoots::fold(name).chars().filter(char::is_ascii_alphanumeric).collect();
    !is_to_retouch(name) && (["livr", "deliver", "export", "retouch"].iter().any(|k| f.contains(k)) || (f.contains("final") && !finale_event(name))) && !f.contains("finalcut")
}

/// « Finale Miss CI », « Demi-finale », « Grande finale » : un concours, pas des fichiers finis.
/// « Finale », « Vidéo finale », « Finale HD », « Stella final » : oui, des fichiers finis.
pub(crate) fn finale_event(name: &str) -> bool {
    const FILE: &[&str] = &["photo", "photos", "video", "videos", "image", "images", "jpeg", "jpg", "tif", "tiff", "hd", "web", "client", "clients", "version", "montage", "film", "export", "exports"];
    let f = crate::shoots::fold(name);
    let ws: Vec<&str> = f.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty() && !w.chars().all(|c| c.is_ascii_digit())).collect();
    let Some(i) = ws.iter().position(|w| ["finale", "finales"].contains(w)) else { return false };
    if i > 0 {
        return ["demi", "quart", "quarts", "grande", "petite", "de", "la"].contains(&ws[i - 1]);
    }
    ws[1..].iter().any(|w| w.len() > 2 && !FILE.contains(w) && !["livr", "export", "retouch"].iter().any(|k| w.starts_with(k)))
}

/// Arborescence sous l'année.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tree {
    /// PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre (par client et date)
    Jour,
    /// PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/<projet>
    Semaine,
    /// PHOTOS/CLIENTS/2026/12 - Décembre/<projet>
    Mois,
    /// CLIENTS/Awa/PHOTOS/Shooting 1 (par ordre alphabétique)
    Nom,
}

pub const LAYOUT_VERSION: u32 = 5;

impl Layout {
    pub fn tree(&self) -> Tree {
        match self.tree.trim() {
            "semaine" => Tree::Semaine,
            "mois" => Tree::Mois,
            "nom" => Tree::Nom,
            _ => Tree::Jour,
        }
    }

    /// Met une ancienne fiche au format actuel. Ne touche à aucun dossier du disque.
    /// - Avant la version 3 (semaines, dossiers préparés, 01_RAW…) -> Année › Mois ›
    ///   « Client - date », photos directement dans le dossier du projet.
    /// - Version 5 : par nom, sans année ni mois, les retouches dans le dossier du client.
    /// Renvoie vrai si la fiche a changé.
    pub fn migrate(&mut self) -> bool {
        if self.version >= LAYOUT_VERSION {
            return false;
        }
        self.to_names();
        self.version = LAYOUT_VERSION;
        true
    }

    /// Dossiers créés dans un projet photo ou vidéo.
    pub fn subdirs(&self, video: bool) -> &[String] {
        if video { &self.video_subdirs } else { &self.photo_subdirs }
    }

    /// Sous-dossier où arrivent les photos / rushes (relatif au projet) : aucun quand ils vont
    /// directement dans le projet, sinon le premier de la liste (01_RAW…).
    pub fn media_subdir(&self, video: bool) -> Option<&str> {
        if self.raw_in_root { None } else { self.subdirs(video).first().map(String::as_str) }
    }

    /// Où vont les fichiers finis d'un shooting rangé par nom.
    pub fn finished_dir(&self, video: bool) -> &str {
        if video { self.video_subdirs.iter().find(|s| is_export_subdir(s)).map_or("EXPORTS", String::as_str) } else { JPEG }
    }

    /// Dossier où arrivent les photos / rushes du projet `pdir`.
    pub fn media_dir(&self, pdir: &Path, video: bool) -> PathBuf {
        self.media_subdir(video).map(|s| pdir.join(s)).unwrap_or_else(|| pdir.to_path_buf())
    }

    /// Mariages et événements : un seul dossier par client, directement sous l'année
    /// (MARIAGES/2026/Stella), même si le shooting dure plusieurs jours (dot, mairie, fête).
    pub fn by_client(&self, category: &str) -> bool {
        self.tree() == Tree::Jour && matches!(category, "mariage" | "evenement")
    }

    /// Modèles et projets perso : un dossier par personne, dans l'ordre alphabétique (PERSO/Awa/2026/Awa - 12 décembre).
    /// La même personne revient souvent : toutes ses séances sont ensemble, pas éparpillées par mois.
    /// Un nom qui se confondrait avec un rangement (« Avril », « Projet ») reste sous son mois.
    pub fn by_name(&self, category: &str, name: &str) -> bool {
        self.tree() == Tree::Jour && category == "perso" && crate::shoots::classify(name) == crate::shoots::Kind::Name
    }

    /// Nom du dossier d'un projet selon son type : « Stella » pour un mariage ou un événement,
    /// « Awa - 12 décembre » sinon. Un nom qui se confondrait avec un rangement (« Avril »,
    /// « Mariage », vide) garde sa date.
    pub fn folder_for(&self, category: &str, name: &str, y: i32, m: u32, d: u32) -> String {
        let n = name.trim();
        if self.by_client(category) && crate::shoots::classify(n) == crate::shoots::Kind::Name {
            return n.to_string();
        }
        self.project_folder(name, y, m, d)
    }

    /// Dossier à part, à la racine du disque : photos retouchées, ou vidéos finales.
    pub fn exports(&self, video: bool) -> &str {
        if video { &self.video_exports } else { &self.photo_exports }
    }

    /// Place, relative au disque, des retouches ou exports d'un projet :
    /// PHOTOS RETOUCHEES/2026/Décembre/« Stella - 12 décembre » (toujours avec la date, pour ne
    /// pas mélanger deux séances du même client).
    pub fn export_rel(&self, video: bool, name: &str, y: i32, m: u32, d: u32) -> PathBuf {
        Path::new(self.exports(video)).join(y.to_string()).join(layout_month_folder(self, m)).join(sanitize(&project_folder_name(name, y, m, d)))
    }

    /// Nom du dossier du projet : « Awa - 12 décembre » (arborescence par client et date),
    /// sinon le nom tel quel.
    pub fn project_folder(&self, name: &str, y: i32, m: u32, d: u32) -> String {
        match self.tree() {
            Tree::Jour => project_folder_name(name, y, m, d),
            _ => name.trim().to_string(),
        }
    }

    /// CLIENTS/Awa/PHOTOS/Shooting 1[/…] : (type, côté vidéo). `rel` : dossiers depuis la racine du disque.
    pub fn named_shoot<'a>(&self, rel: impl IntoIterator<Item = &'a str>) -> Option<(String, bool)> {
        use crate::shoots::fold;
        let mut it = rel.into_iter();
        let (cat, _, side, shoot) = (it.next()?, it.next()?, it.next()?, it.next()?);
        if self.tree() != Tree::Nom || shoot_number(shoot).is_none() {
            return None;
        }
        let video = fold(side) == fold(&self.videos);
        if !video && fold(side) != fold(&self.photos) {
            return None;
        }
        // Un type ajouté après l'enregistrement du disque prend son dossier par défaut.
        let known = self.categories.iter().cloned().chain(Self::by_names().categories.into_iter().filter(|d| !self.categories.iter().any(|c| c.key == d.key)));
        known.into_iter().find(|c| fold(&c.folder) == fold(cat)).map(|c| (c.key, video))
    }
}

/// « Shooting 2 », « Tournage 1 », « Shooting 3 - DOT » : son numéro.
pub fn shoot_number(name: &str) -> Option<u32> {
    let f = crate::shoots::fold(name.trim());
    let r = f.strip_prefix("shooting ").or_else(|| f.strip_prefix("tournage "))?;
    let n: String = r.chars().take_while(char::is_ascii_digit).collect();
    (n.len() <= 4 && matches!(r[n.len()..].chars().next(), None | Some(' '))).then(|| n.parse().ok()).flatten()
}

/// « Shooting » ou « Tournage », devant son numéro.
pub fn shoot_word(video: bool) -> &'static str {
    if video { "Tournage" } else { "Shooting" }
}

/// Ce dossier est-il un shooting rangé par nom (ou dedans) ? Rend le shooting et la disposition du disque.
pub fn named_shoot_of(dir: &Path) -> Option<(PathBuf, Layout, bool)> {
    let root = drive_root_of(dir)?;
    let l = read_config(&root)?.layout;
    let rel: Vec<String> = dir.strip_prefix(&root).ok()?.iter().map(|c| c.to_string_lossy().into_owned()).collect();
    let (_, video) = l.named_shoot(rel.iter().map(String::as_str))?;
    Some((rel[..4].iter().fold(root, |p, c| p.join(c)), l, video))
}

/// Le photographe a écrit « pas concerné » dans le nom de ce dossier, ou d'un dossier au-dessus : on n'y
/// range rien, on n'y déplace rien, on n'y supprime rien.
pub fn off_limits(path: &Path) -> bool {
    path.iter().any(|c| off_limits_name(&c.to_string_lossy()))
}

/// Un dossier « pas concerné » est-il quelque part dans celui-ci ?
pub fn holds_off_limits(dir: &Path) -> bool {
    sub_dirs(dir).iter().any(|d| off_limits_name(&crate::shoots::label(d)) || holds_off_limits(d))
}

/// Refus clair avant de déplacer, renommer ou supprimer : ces chemins sont-ils dans (ou contiennent-ils) un
/// dossier « pas concerné » ?
pub fn check_off_limits<P: AsRef<Path>>(paths: &[P]) -> Result<(), String> {
    for p in paths.iter().map(AsRef::as_ref) {
        if let Some(n) = p.iter().map(|c| c.to_string_lossy()).find(|c| off_limits_name(c)) {
            if crate::sauvegarde::is_home(&n) {
                return Err(crate::sauvegarde::KEEP.into());
            }
            return Err(format!("« {n} » est marqué « pas concerné » : je n'y touche pas. Enlevez ces mots du nom du dossier (sur votre ordinateur) si vous voulez y toucher."));
        }
        if holds_off_limits(p) {
            return Err(format!("« {} » contient un dossier marqué « pas concerné », ou vos sauvegardes : je n'y touche pas. Sortez-le d'abord, ou enlevez ces mots de son nom.", crate::shoots::label(p)));
        }
    }
    Ok(())
}

/// Vrai aussi pour le dossier des sauvegardes : un double de chaque fichier, à ne ranger, nettoyer ni suivre.
pub fn off_limits_name(name: &str) -> bool {
    if crate::sauvegarde::is_home(name) {
        return true;
    }
    let ws: String = crate::shoots::fold(name).chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    ws.contains("pasconcerne") || ws.contains("nonconcerne")
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DriveConfig {
    pub id: String,
    pub name: String,
    /// "baladeur" (disque de travail qui se déplace) ou "archive" (disque fixe).
    pub role: String,
    #[serde(default)]
    pub layout: Layout,
    #[serde(default)]
    pub created: u64,
    /// Places montrées par le photographe (habits.rs).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub habits: Vec<crate::habits::Habit>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Volume {
    pub name: String,
    pub path: String,
    pub config: Option<DriveConfig>,
    /// Carte mémoire d'appareil (dossier DCIM, ou PRIVATE pour les vidéos Sony/Canon).
    pub is_card: bool,
}

pub fn marker_path(root: &Path) -> PathBuf {
    root.join(MARKER_DIR).join(MARKER)
}

/// Lit la fiche du disque ; une fiche d'une ancienne version est mise à jour et réécrite
/// (si l'écriture échoue, disque en lecture seule par exemple, on continue quand même).
pub fn read_config(root: &Path) -> Option<DriveConfig> {
    let mut c: DriveConfig = serde_json::from_str(&fs::read_to_string(marker_path(root)).ok()?).ok()?;
    if c.layout.migrate() {
        let _ = write_config(root, &c);
    }
    Some(c)
}

pub fn write_config(root: &Path, c: &DriveConfig) -> Result<(), String> {
    // Une fiche enregistrée par l'appli suit les réglages actuels : jamais remigrée ensuite.
    let mut c = c.clone();
    c.layout.version = c.layout.version.max(LAYOUT_VERSION);
    let c = &c;
    let d = root.join(MARKER_DIR);
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("attrib")
            .arg("+h")
            .arg(&d)
            .creation_flags(0x0800_0000)
            .status();
    }
    let s = serde_json::to_string_pretty(c).map_err(|e| e.to_string())?;
    fs::write(marker_path(root), s).map_err(|e| e.to_string())
}

/// Racine du disque Sixtine Studio 8 qui contient `path`.
pub fn drive_root_of(path: &Path) -> Option<PathBuf> {
    path.ancestors().find(|a| marker_path(a).exists()).map(Path::to_path_buf)
}

#[cfg(target_os = "windows")]
fn label(letter: char) -> String {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("cmd")
        // /U : sortie en UTF-16, pour que les noms accentués restent lisibles.
        .args(["/U", "/C", &format!("vol {letter}:")])
        .creation_flags(0x0800_0000)
        .output();
    if let Ok(o) = out {
        let wide: Vec<u16> = o.stdout.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        let s = String::from_utf16_lossy(&wide);
        if let Some(line) = s.lines().next() {
            // « Le volume dans le lecteur D s'appelle XXX » / « Volume in drive D is XXX »
            for sep in [" s'appelle ", " is "] {
                if let Some(i) = line.rfind(sep) {
                    let n = line[i + sep.len()..].trim();
                    if !n.is_empty() {
                        return n.to_string();
                    }
                }
            }
        }
    }
    format!("Disque {letter}:")
}

/// Ce disque répond-il ? Un disque du réseau éteint met jusqu'à vingt secondes à le dire : on attend une
/// seconde, puis sa dernière réponse connue sert pendant que la question suit son cours.
#[cfg(target_os = "windows")]
fn answers(l: char, p: &Path) -> bool {
    use std::sync::{mpsc, Mutex};
    use std::time::{Duration, Instant};
    use windows::{core::HSTRING, Win32::Storage::FileSystem::GetDriveTypeW};
    const REMOTE: u32 = 4;
    if unsafe { GetDriveTypeW(&HSTRING::from(p)) } != REMOTE {
        return fs::metadata(p).is_ok();
    }
    // Par lettre : dernière réponse, son heure, question en cours.
    static NET: Mutex<Vec<(char, bool, Instant, bool)>> = Mutex::new(Vec::new());
    let set = move |ok: Option<bool>| {
        let mut v = NET.lock().unwrap_or_else(|e| e.into_inner());
        let was = v.iter().position(|x| x.0 == l).map(|i| v.swap_remove(i)).is_some_and(|x| x.1);
        v.push((l, ok.unwrap_or(was), Instant::now(), ok.is_none()));
        ok.unwrap_or(was)
    };
    if let Some(x) = NET.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|x| x.0 == l) {
        if x.3 || x.2.elapsed() < Duration::from_secs(10) {
            return x.1;
        }
    }
    let was = set(None);
    let (tx, rx) = mpsc::channel();
    let p = p.to_path_buf();
    std::thread::spawn(move || {
        let ok = fs::metadata(&p).is_ok();
        set(Some(ok));
        let _ = tx.send(ok);
    });
    rx.recv_timeout(Duration::from_secs(1)).unwrap_or(was)
}

/// Disques montés (sans lire leurs fiches).
pub fn mounted() -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    #[cfg(target_os = "macos")]
    if let Ok(rd) = fs::read_dir("/Volumes") {
        for e in rd.flatten() {
            let p = e.path();
            // Le disque système apparaît comme un lien vers « / ».
            if fs::read_link(&p).map(|l| l == Path::new("/")).unwrap_or(false) {
                continue;
            }
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name == "Macintosh HD" || name == "Recovery" {
                continue;
            }
            out.push((name, p));
        }
    }
    #[cfg(target_os = "windows")]
    {
        use std::sync::{Mutex, OnceLock};
        type Names = Mutex<std::collections::HashMap<char, (String, std::time::Instant)>>;
        static LABELS: OnceLock<Names> = OnceLock::new();
        let labels = LABELS.get_or_init(|| Mutex::new(Default::default()));
        let mask = unsafe { windows::Win32::Storage::FileSystem::GetLogicalDrives() };
        for l in ('C'..='Z').filter(|l| mask & (1 << (*l as u32 - 'A' as u32)) != 0) {
            let p = PathBuf::from(format!("{l}:\\"));
            let mut m = labels.lock().unwrap_or_else(|e| e.into_inner());
            if answers(l, &p) {
                // Relu chaque minute : un disque renommé dans l'Explorateur change de nom ici aussi.
                let e = m.entry(l).or_insert_with(|| (label(l), std::time::Instant::now()));
                if e.1.elapsed().as_secs() > 60 {
                    *e = (label(l), std::time::Instant::now());
                }
                out.push((e.0.clone(), p));
            } else {
                m.remove(&l);
            }
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let user = std::env::var("USER").unwrap_or_default();
        for base in [format!("/media/{user}"), format!("/run/media/{user}"), "/mnt".to_string()] {
            if let Ok(rd) = fs::read_dir(&base) {
                for e in rd.flatten() {
                    if e.path().is_dir() {
                        out.push((e.file_name().to_string_lossy().into_owned(), e.path()));
                    }
                }
            }
        }
    }
    out
}

pub fn volumes() -> Vec<Volume> {
    mounted()
        .into_iter()
        // Un installeur ouvert (.dmg) n'est pas un disque de travail.
        .filter(|(_, p)| !crate::projects::is_installer_volume(p))
        .map(|(name, p)| Volume {
            is_card: ["DCIM", "PRIVATE/M4ROOT", "AVCHD", "CLIP"].iter().any(|d| p.join(d).is_dir()),
            config: read_config(&p),
            name,
            path: p.to_string_lossy().into_owned(),
        })
        .collect()
}

pub fn register(root: &Path, name: &str, role: &str) -> Result<DriveConfig, String> {
    let now = crate::projects::now();
    let c = match read_config(root) {
        Some(mut c) => {
            c.name = name.into();
            c.role = role.into();
            c
        }
        None => DriveConfig {
            id: format!("{:016x}", xxhash_rust::xxh3::xxh3_64(format!("{}{now}", root.display()).as_bytes())),
            name: name.into(),
            role: role.into(),
            layout: Layout::default(),
            created: now,
            habits: Vec::new(),
        },
    };
    write_config(root, &c)?;
    Ok(c)
}

// ---------- arborescence : année / mois / jour (ou semaine) ----------

pub const MONTHS: [&str; 12] = [
    "Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre",
    "Novembre", "Décembre",
];
const MONTHS_SHORT: [&str; 12] = [
    "janv", "févr", "mars", "avr", "mai", "juin", "juil", "août", "sept", "oct", "nov", "déc",
];

pub fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        _ => 28,
    }
}

/// Semaines du mois : 1-7, 8-14, 15-21, 22-28, 29-fin.
pub fn weeks(y: i32, m: u32) -> Vec<(u32, u32, u32)> {
    let dim = days_in_month(y, m);
    (0..5)
        .filter_map(|i| {
            let a = i * 7 + 1;
            (a <= dim).then(|| (i + 1, a, if i == 4 { dim } else { (a + 6).min(dim) }))
        })
        .collect()
}

/// Ancien nom de dossier de mois (« 12 - Décembre ») : arborescences semaine et mois.
pub fn month_folder(m: u32) -> String {
    format!("{m:02} - {}", MONTHS[(m - 1) as usize])
}

/// Dossier du mois selon l'arborescence du disque : « Décembre » (jour) ou « 12 - Décembre ».
pub fn layout_month_folder(l: &Layout, m: u32) -> String {
    match l.tree() {
        Tree::Jour | Tree::Nom => MONTHS[(m - 1) as usize].to_string(),
        _ => month_folder(m),
    }
}

/// Dossier d'un projet : « Awa - 05 décembre », « Mariage Kouamé & Ama - 16 mai ». Une date déjà
/// écrite au bout du nom n'est jamais doublée :
/// - « Awa - 12 décembre », « Awa - 5 décembre » (même mois que le shooting) : gardé tel quel ;
/// - « Awa - 12 décembre 2026 », « Awa le 12 décembre », « Séance du 2023-02-02 » : remis au format
///   « Awa - 12 décembre » ;
/// - une date d'un AUTRE mois (« Awa - 03 janvier » pour un shooting du 12/12) est remplacée par celle du
///   shooting : le projet est rangé sous le mois du shooting, son nom doit le dire (sinon le rangement
///   du disque le trouverait hors de sa place).
///   Sans tiret (« Studio 8 mai »), une date n'est reconnue que si c'est le jour même du shooting.
pub fn project_folder_name(name: &str, y: i32, m: u32, d: u32) -> String {
    let name = name.trim();
    let dim = days_in_month(y, m);
    let shoot_day = d.clamp(1, dim);
    // « Awa - 12 décembre (2) » : deuxième dossier du même nom, déjà daté.
    let single = crate::shoots::without_copy_number(name);
    if single != name && crate::shoots::project_date(name).is_some_and(|(_, dd, dm)| dm == m && dd <= dim) {
        return name.to_string();
    }
    if let Some(t) = crate::shoots::trailing_date(name) {
        let same_month = t.month == m && t.day <= dim && t.year.is_none_or(|ty| ty == y);
        if t.exact || (same_month && t.day == shoot_day) {
            if same_month && t.year.is_none() && crate::shoots::project_date(name).is_some() {
                return name.to_string();
            }
            return format!("{} - {}", t.base, day_folder(m, if same_month { t.day } else { shoot_day }));
        }
    }
    let date = day_folder(m, shoot_day);
    if name.is_empty() { date } else { format!("{name} - {date}") }
}

/// Jour sur 2 chiffres et mois en minuscules : « 05 décembre », « 01 août ».
pub fn day_folder(m: u32, d: u32) -> String {
    format!("{d:02} {}", MONTHS[(m - 1) as usize].to_lowercase())
}

pub fn week_folder(m: u32, n: u32, a: u32, b: u32) -> String {
    format!("Semaine {n} - {a:02} au {b:02} {}", MONTHS_SHORT[(m - 1) as usize])
}

pub fn week_of(d: u32) -> u32 {
    ((d.max(1) - 1) / 7).min(4) + 1
}

/// Dossier où se rangent les projets de cette date (rien n'est créé ici) :
/// jour -> …/2026/Décembre (le projet s'y appelle « Awa - 12 décembre »), ou …/2026 pour un mariage
/// ou un événement (le projet s'y appelle « Stella », voir `folder_for`), ou …/PERSO/Awa/2026 pour un modèle ;
/// semaine -> …/2026/12 - Décembre/Semaine 3 - … ; mois -> …/2026/12 - Décembre.
/// Par nom : CLIENTS/Awa/PHOTOS (le projet s'y appelle « Shooting 1 », voir `shoot_dir`).
pub fn shoot_parent(root: &Path, l: &Layout, video: bool, cat: &Category, name: &str, y: i32, m: u32, d: u32) -> PathBuf {
    let side = if video { &l.videos } else { &l.photos };
    let name = if l.tree() == Tree::Nom { person_name(&cat.key, name) } else { project_base(name) };
    // « awa » : c'est le dossier « Awa » déjà là.
    let own = |base: &Path| {
        let own = Some(sanitize(&name)).filter(|n| !n.is_empty()).unwrap_or_else(|| "Sans nom".into());
        let there = if root.as_os_str().is_empty() { None } else { sub_dirs(base).into_iter().find(|s| crate::shoots::fold(&crate::shoots::label(s)) == crate::shoots::fold(&own)) };
        there.unwrap_or_else(|| base.join(own))
    };
    if l.tree() == Tree::Nom {
        return own(&root.join(&cat.folder)).join(side);
    }
    let base = root.join(side).join(&cat.folder);
    if l.by_name(&cat.key, &name) {
        return own(&base).join(y.to_string());
    }
    let base = base.join(y.to_string());
    if l.by_client(&cat.key) {
        return base;
    }
    let base = base.join(layout_month_folder(l, m));
    match l.tree() {
        Tree::Jour | Tree::Mois | Tree::Nom => base,
        Tree::Semaine => {
            let n = week_of(d);
            let (_, a, b) = weeks(y, m)[(n - 1) as usize];
            base.join(week_folder(m, n, a, b))
        }
    }
}

/// Dossier d'un shooting rangé par nom : celui de ce jour-là s'il existe (une autre carte), sinon le
/// numéro suivant. Rien n'est créé ici.
pub fn shoot_dir(root: &Path, l: &Layout, video: bool, cat: &Category, name: &str, y: i32, m: u32, d: u32) -> PathBuf {
    let parent = shoot_parent(root, l, video, cat, name, y, m, d);
    let date = format!("{y:04}-{m:02}-{d:02}");
    let subs: Vec<(u32, PathBuf)> = sub_dirs(&parent).into_iter().filter_map(|s| Some((shoot_number(&crate::shoots::label(&s))?, s))).collect();
    if let Some((_, s)) = subs.iter().find(|(_, s)| crate::projects::load(s).is_some_and(|p| p.shoot_date == date)) {
        return s.clone();
    }
    // « Shooting 1 » préparé et encore vide : il sert.
    if let Some((_, s)) = subs.iter().filter(|(_, s)| crate::projects::load(s).is_none() && !off_limits(s) && !has_files(s)).min() {
        return s.clone();
    }
    let n = subs.iter().map(|x| x.0).max().unwrap_or(0) + 1;
    parent.join(format!("{} {n}", shoot_word(video)))
}

/// Nom du dossier d'une personne, d'après le nom donné à une séance : « Awa - 12 décembre » -> « Awa »,
/// « Mariage de Stella et Marc » (un mariage) -> « Stella et Marc ». Un type tout seul (« Mariage ») ne nomme personne.
pub fn person_name(category: &str, name: &str) -> String {
    let base = project_base(name);
    let mut n = base.trim();
    if matches!(category, "mariage" | "evenement") {
        let f = crate::shoots::fold(n);
        let cut = ["mariage ", "wedding "].iter().find(|w| f.starts_with(**w)).map_or(0, |w| w.len());
        // Ces mots s'écrivent sans accent : autant de lettres dans le nom que dans sa forme simple.
        let rest: String = n.chars().skip(cut).collect();
        let low = rest.to_lowercase();
        let link = ["de ", "des ", "du ", "d'", "d’", "- "].iter().find(|w| cut > 0 && low.starts_with(**w)).map_or(0, |w| w.chars().count());
        let rest: String = rest.chars().skip(link).collect();
        let rest = rest.trim();
        if cut > 0 && !rest.is_empty() && !rest.chars().next().is_some_and(|c| c.is_ascii_digit()) {
            return rest.to_string();
        }
    }
    if matches!(crate::shoots::classify(n), crate::shoots::Kind::Category(_) | crate::shoots::Kind::Generic | crate::shoots::Kind::Work) {
        n = "";
    }
    n.to_string()
}

/// « Awa - 12 décembre (2) » -> « Awa ».
pub fn project_base(name: &str) -> String {
    let single = crate::shoots::without_copy_number(name.trim());
    crate::shoots::trailing_date(single).map_or_else(|| single.to_string(), |t| t.base.to_string())
}

fn placeholder_name(cat: &Category, i: u32) -> String {
    format!("{} {i}", cat.prefix)
}

fn make_project_dirs(dir: &Path, subdirs: &[String]) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    for s in subdirs {
        fs::create_dir_all(dir.join(s))?;
    }
    Ok(())
}

/// Arborescence semaine : prépare les semaines à venir du mois (et la 1re semaine du mois
/// suivant en fin de mois). Une semaine déjà créée n'est jamais modifiée. Arborescence jour :
/// rien n'est préparé, les dossiers se créent à l'import.
pub fn ensure_tree(root: &Path, y: i32, m: u32, d: u32) -> Result<u32, String> {
    let c = read_config(root).ok_or("disque non enregistré")?;
    let l = &c.layout;
    if matches!(l.tree(), Tree::Jour | Tree::Nom) {
        return Ok(0);
    }
    let mut created = 0;
    let mut targets: Vec<(i32, u32, u32, u32, u32)> = weeks(y, m)
        .into_iter()
        .filter(|(_, _, b)| *b >= d)
        .map(|(n, a, b)| (y, m, n, a, b))
        .collect();
    if d + 7 > days_in_month(y, m) {
        let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
        let (n, a, b) = weeks(ny, nm)[0];
        targets.push((ny, nm, n, a, b));
    }
    for video in [false, true] {
        let subdirs = if video { &l.video_subdirs } else { &l.photo_subdirs };
        for cat in &l.categories {
            for &(ty, tm, n, a, b) in &targets {
                let month = root
                    .join(if video { &l.videos } else { &l.photos })
                    .join(&cat.folder)
                    .join(ty.to_string())
                    .join(month_folder(tm));
                if l.tree() == Tree::Mois {
                    fs::create_dir_all(&month).map_err(|e| e.to_string())?;
                    continue;
                }
                let week = month.join(week_folder(tm, n, a, b));
                if week.exists() {
                    continue;
                }
                for i in 1..=l.placeholders {
                    make_project_dirs(&week.join(placeholder_name(cat, i)), subdirs).map_err(|e| e.to_string())?;
                }
                fs::create_dir_all(&week).map_err(|e| e.to_string())?;
                created += 1;
            }
        }
    }
    Ok(created)
}

fn is_junk(name: &str) -> bool {
    name == ".DS_Store" || name == "Thumbs.db" || name == "desktop.ini" || name.starts_with("._")
}

/// Le dossier contient-il un vrai fichier (même plus bas) ? En cas de doute (lecture impossible,
/// disque capricieux), on répond oui : un dossier illisible n'est jamais considéré comme vide.
fn has_files(dir: &Path) -> bool {
    let Ok(rd) = fs::read_dir(dir) else { return true };
    for e in rd {
        let Ok(e) = e else { return true };
        let Ok(t) = e.file_type() else { return true };
        let name = e.file_name().to_string_lossy().into_owned();
        if t.is_dir() {
            if has_files(&e.path()) {
                return true;
            }
        } else if !is_junk(&name) {
            return true;
        }
    }
    false
}

/// Dossiers inutilisés : sous PHOTOS / VIDEOS, à l'intérieur de chaque dossier de type (CLIENTS,
/// MARIAGES…), ceux qui ne contiennent aucun fichier, même plus bas (01_RAW, 03_A_RETOUCHER,
/// « Client 2 » préparés, semaines, jours ou mois vides). Jamais proposés : les dossiers de base,
/// les dossiers de travail d'un projet (02_SELECTION, 02_MONTAGE, 03_ASSETS, ou un ancien
/// 04_LIVRAISON / 03_EXPORT, vides en attendant la sélection du client) et un projet vide créé il y a moins de 7 jours.
pub fn unused_dirs(root: &Path) -> Result<Vec<String>, String> {
    let c = read_config(root).ok_or("disque non enregistré")?;
    let mut out = Vec::new();
    let mut bases = vec![c.layout.photos.clone(), c.layout.videos.clone()];
    bases.dedup();
    for b in bases.iter().filter(|b| safe_rel(b)) {
        for cat in sub_dirs(&root.join(b)) {
            for d in sub_dirs(&cat) {
                collect_unused(&c.layout, &d, true, &mut out);
            }
        }
    }
    if c.layout.tree() == Tree::Nom {
        // CLIENTS/Awa/PHOTOS : tout ce qui est vide sous une personne.
        for cat in c.layout.categories.iter().filter(|k| safe_rel(&k.folder)) {
            for d in sub_dirs(&root.join(&cat.folder)).iter().flat_map(|who| sub_dirs(who)) {
                collect_unused(&c.layout, &d, false, &mut out);
            }
        }
    }
    Ok(out.into_iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

/// Dossier de travail gardé même vide : un sous-dossier de la fiche (02_SELECTION…) ou une
/// sélection, un montage, des assets, et les livraisons et exports de l'ancien rangement.
fn kept_work_dir(l: &Layout, name: &str) -> bool {
    let n = name.trim();
    if l.photo_subdirs.iter().chain(&l.video_subdirs).any(|s| s.trim().eq_ignore_ascii_case(n)) {
        return true;
    }
    // « 02_SELECTION », « 03 - Export » : numéro de rangement devant.
    let core = work_core(n);
    ["selection", "selections", "livraison", "livraisons", "montage", "montages", "export", "exports", "asset", "assets"].contains(&core.as_str())
}

/// Nom compacté sans numéro de rangement : « 02_SELECTION », « Sélection » et
/// « SELECTION CLIENT AWA » -> « selection ».
pub(crate) fn work_core(name: &str) -> String {
    if crate::shoots::is_named_selection(name) {
        return "selection".into();
    }
    let ws: Vec<String> = crate::shoots::fold(name.trim()).split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect();
    ws.iter().skip_while(|w| ws.len() > 1 && w.chars().all(|c| c.is_ascii_digit())).cloned().collect()
}

/// Dossiers de travail à ajouter dans un projet déjà rempli (rangement d'un disque) : ceux de la
/// fiche (02_SELECTION / 02_MONTAGE, 03_ASSETS) dont le projet n'a pas déjà
/// l'équivalent (« Sélection » vaut 02_SELECTION). Rien quand les fichiers vont dans 01_RAW.
pub fn work_dirs_to_create(l: &Layout, dir: &Path, video: bool) -> Vec<String> {
    if !l.raw_in_root {
        return Vec::new();
    }
    let have: Vec<String> = sub_dirs(dir).iter().filter_map(|s| s.file_name()).map(|n| work_core(&n.to_string_lossy())).collect();
    l.subdirs(video).iter().filter(|s| !have.contains(&work_core(s))).cloned().collect()
}

/// « Client 2 », « Mariage 1 » : dossier préparé par l'ancienne disposition.
fn is_placeholder(l: &Layout, name: &str) -> bool {
    let n = name.trim();
    l.categories.iter().chain(Layout::default().categories.iter()).any(|c| {
        n.strip_prefix(c.prefix.as_str()).and_then(|r| r.strip_prefix(' ')).is_some_and(|r| !r.is_empty() && r.chars().all(|c| c.is_ascii_digit()))
    })
}

const RECENT_MS: u64 = 7 * 24 * 3600 * 1000;

/// Dossier de projet (« Awa - 12 décembre », ou qui contient 02_SELECTION…) créé il y a moins de
/// 7 jours : le shooting va arriver, on ne le propose pas au ménage même vide.
fn recent_project(l: &Layout, dir: &Path) -> bool {
    let name = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if is_placeholder(l, &name) {
        return false;
    }
    let project = crate::shoots::project_date(&name).is_some()
        || sub_dirs(dir).iter().any(|s| s.file_name().is_some_and(|n| kept_work_dir(l, &n.to_string_lossy())));
    if !project {
        return false;
    }
    let Ok(md) = fs::metadata(dir) else { return true };
    // Date de modification : celle de la création pour un dossier resté vide, et plus récente si
    // on y a travaillé (on garde alors d'autant plus).
    let Ok(t) = md.modified().or_else(|_| md.created()) else { return true };
    let ms = t.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    crate::projects::now().saturating_sub(ms) < RECENT_MS
}

/// Un projet récent est-il dans ce dossier (lui compris) ?
fn holds_recent_project(l: &Layout, dir: &Path, depth: u32) -> bool {
    recent_project(l, dir) || (depth > 0 && sub_dirs(dir).iter().any(|s| holds_recent_project(l, s, depth - 1)))
}

/// Un dossier de travail (02_SELECTION, 02_MONTAGE, 03_ASSETS…) est-il PLUS BAS dans ce dossier ?
/// Ceux d'un dossier préparé vide (« Client 1/02_SELECTION ») ne comptent pas : ce squelette de
/// l'ancienne version part en entier.
fn holds_work_dir(l: &Layout, dir: &Path) -> bool {
    sub_dirs(dir).iter().any(|s| {
        let n = s.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        !is_placeholder(l, &n) && (kept_work_dir(l, &n) || holds_work_dir(l, s))
    })
}

/// Nom d'un dossier que l'application (ancienne ou nouvelle version) crée d'elle-même : année, mois
/// (« Décembre », « 12 - Décembre »), semaine, jour (« 12 décembre »), « Client 1 », 01_RAW,
/// 03_A_RETOUCHER, un sous-dossier de la fiche… Un nom de client, un projet, une session Capture One
/// n'en sont pas.
fn generated_name(l: &Layout, name: &str) -> bool {
    let n = name.trim();
    let f = crate::shoots::fold(n);
    let months: Vec<String> = MONTHS.iter().map(|m| crate::shoots::fold(m)).collect();
    let digits = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit());
    if n.len() == 4 && digits(n) && (n.starts_with("19") || n.starts_with("20")) {
        return true;
    }
    if months.contains(&f) {
        return true;
    }
    // « 12 - Décembre » (ancien mois) et « 12 décembre » (jour de la version intermédiaire).
    if let Some((a, b)) = f.split_once(" - ").or_else(|| f.split_once(' ')) {
        if a.len() <= 2 && digits(a) && months.contains(&b.trim().to_string()) {
            return true;
        }
    }
    if f.strip_prefix("semaine ").is_some_and(|r| r.chars().next().is_some_and(|c| c.is_ascii_digit())) {
        return true;
    }
    // 01_RAW, 03_A_RETOUCHER, 02_SELECTION… (numéro sur 2 chiffres, tiret bas).
    let b = f.as_bytes();
    if b.len() > 3 && b[0] == b'0' && b[1].is_ascii_digit() && b[2] == b'_' && f[3..].chars().all(|c| c.is_ascii_lowercase() || c == '_') {
        return true;
    }
    let core = work_core(n);
    is_placeholder(l, n)
        || kept_work_dir(l, n)
        || ["raw", "rushes", "aretoucher", "retoucheafaire"].contains(&core.as_str())
        || l.photo_subdirs.iter().chain(&l.video_subdirs).any(|s| s.trim().eq_ignore_ascii_case(n))
}

/// Tous les dossiers sous `dir` (lui exclu) ont-ils un nom créé par l'application ?
fn only_generated_below(l: &Layout, dir: &Path) -> bool {
    sub_dirs(dir).iter().all(|s| {
        let n = s.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        generated_name(l, &n) && only_generated_below(l, s)
    })
}

/// Peut-on proposer (et retirer) ce dossier vide ? Jamais un dossier de travail, ni un dossier qui en
/// contient un (02_SELECTION d'un vieux projet vide…), ni un projet récent.
fn removable(l: &Layout, dir: &Path) -> bool {
    let name = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    !kept_work_dir(l, &name) && !holds_work_dir(l, dir) && !holds_recent_project(l, dir, 6) && !off_limits(dir) && !holds_off_limits(dir)
}

fn safe_rel(p: &str) -> bool {
    let p = Path::new(p.trim());
    !p.as_os_str().is_empty() && p.components().all(|c| matches!(c, std::path::Component::Normal(_)))
}

fn sub_dirs(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = fs::read_dir(dir) else { return Vec::new() };
    let mut v: Vec<PathBuf> = rd.flatten().filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false)).map(|e| e.path()).collect();
    v.sort();
    v
}

/// `gen_path` : tous les niveaux depuis la catégorie jusqu'à `dir` compris ont un nom créé par
/// l'application (2026 › Décembre, 2026 › 12 - Décembre › Semaine 3…).
fn collect_unused(l: &Layout, dir: &Path, gen_path: bool, out: &mut Vec<PathBuf>) {
    let name = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    // Dossier de travail (02_SELECTION…) : ni lui ni rien dedans. « Pas concerné » : jamais.
    if kept_work_dir(l, &name) || off_limits_name(&name) {
        return;
    }
    let gen_path = gen_path && generated_name(l, &name);
    if !has_files(dir) {
        if recent_project(l, dir) {
            // Projet récent encore vide : gardé tel quel.
            return;
        }
        // Le dossier le plus haut est proposé, sauf s'il contient un dossier de travail ou un projet
        // récent, ou si son chemin n'a que des noms de l'application alors qu'un dossier nommé autrement
        // (client créé à la main…) est plus bas : la fenêtre du démarrage, qui ne juge que le chemin
        // proposé, le prendrait pour un reste de l'ancienne version. On regarde alors plus bas.
        if !holds_work_dir(l, dir) && !holds_recent_project(l, dir, 6) && (!gen_path || only_generated_below(l, dir)) {
            out.push(dir.to_path_buf());
            return;
        }
    }
    for s in sub_dirs(dir) {
        collect_unused(l, &s, gen_path, out);
    }
}

/// Retire un dossier vide de bas en haut : seuls les petits fichiers système (.DS_Store…) sont
/// effacés, et `remove_dir` refuse tout dossier qui contiendrait encore quelque chose.
fn remove_empty(l: &Layout, dir: &Path) -> std::io::Result<()> {
    let in_placeholder = dir.file_name().is_some_and(|n| is_placeholder(l, &n.to_string_lossy()));
    for e in fs::read_dir(dir)? {
        let e = e?;
        let t = e.file_type()?;
        if t.is_dir() {
            // Garde-fou : un dossier de travail n'est jamais effacé (sauf le squelette d'un « Client 1 » préparé).
            if !in_placeholder && kept_work_dir(l, &e.file_name().to_string_lossy()) {
                return Err(std::io::Error::other("dossier de travail"));
            }
            remove_empty(l, &e.path())?;
        } else if is_junk(&e.file_name().to_string_lossy()) {
            fs::remove_file(e.path())?;
        } else {
            return Err(std::io::Error::other("fichier présent"));
        }
    }
    fs::remove_dir(dir)
}

/// Supprime les dossiers listés, seulement s'ils sont sur ce disque et toujours vides.
pub fn remove_unused(root: &Path, dirs: &[String]) -> Result<usize, String> {
    let l = read_config(root).map(|c| c.layout).unwrap_or_default();
    let mut n = 0;
    for d in dirs {
        let p = Path::new(d);
        let inside = p.strip_prefix(root).map(|r| r.components().count() >= 3 && r.components().all(|c| matches!(c, std::path::Component::Normal(_)))).unwrap_or(false);
        if !inside || !p.is_dir() || has_files(p) || !removable(&l, p) {
            continue;
        }
        if remove_empty(&l, p).is_ok() {
            n += 1;
        }
    }
    Ok(n)
}

/// Dossier du projet sous `week` (jour, semaine ou mois) : réutilise un dossier du même nom,
/// sinon (si le disque a des dossiers préparés) renomme le premier encore vide
/// (« Client 1 »…), sinon en crée un. Sous-dossiers créés seulement si la liste en a.
pub fn project_dir(week: &Path, cat: &Category, name: &str, subdirs: &[String], placeholders: bool) -> Result<PathBuf, String> {
    let name = sanitize(name);
    if name.is_empty() {
        return Err("nom de projet vide".into());
    }
    fs::create_dir_all(week).map_err(|e| e.to_string())?;
    let target = week.join(&name);
    if placeholders && !target.exists() {
        let mut free: Vec<(u32, PathBuf)> = fs::read_dir(week)
            .map_err(|e| e.to_string())?
            .flatten()
            .filter_map(|e| {
                let n = e.file_name().to_string_lossy().into_owned();
                let num: u32 = n.strip_prefix(&format!("{} ", cat.prefix))?.trim().parse().ok()?;
                (e.path().is_dir() && !has_files(&e.path())).then(|| (num, e.path()))
            })
            .collect();
        free.sort();
        if let Some((_, p)) = free.first() {
            fs::rename(p, &target).map_err(|e| e.to_string())?;
        }
    }
    make_project_dirs(&target, subdirs).map_err(|e| e.to_string())?;
    Ok(target)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Ancienne disposition (semaines, « Client 1…4 », 01_RAW…), choisie explicitement.
    pub(crate) fn weekly_layout() -> Layout {
        Layout {
            tree: "semaine".into(),
            weekly: true,
            raw_in_root: false,
            placeholders: 4,
            photo_subdirs: ["01_RAW", "02_SELECTION", "03_A_RETOUCHER", "04_LIVRAISON"].map(String::from).to_vec(),
            video_subdirs: ["01_RUSHES", "02_MONTAGE", "03_EXPORT"].map(String::from).to_vec(),
            ..Layout::default()
        }
    }

    /// Enregistre le disque avec l'ancienne disposition par semaine.
    pub(crate) fn register_weekly(root: &Path, name: &str) {
        let mut c = register(root, name, "baladeur").unwrap();
        c.layout = weekly_layout();
        write_config(root, &c).unwrap();
    }

    /// Un disque rangé par nom (le rangement de tous les disques depuis la version 5).
    pub(crate) fn register_named(root: &Path, role: &str) -> Layout {
        let mut c = register(root, "Disque", role).unwrap();
        c.layout = Layout::by_names();
        write_config(root, &c).unwrap();
        c.layout
    }

    #[test]
    fn unused_dirs_are_only_empty_ones() {
        let root = std::env::temp_dir().join("planche_unused_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        register_weekly(&root, "B");
        ensure_tree(&root, 2026, 12, 20).unwrap();
        let keep = root.join("PHOTOS/CLIENTS/2026/Projet Awa/01_RAW");
        fs::create_dir_all(&keep).unwrap();
        fs::write(keep.join("DSC_1.NEF"), b"x").unwrap();
        fs::write(root.join("PHOTOS/CLIENTS/.DS_Store"), b"x").unwrap();
        let list = unused_dirs(&root).unwrap();
        assert!(!list.is_empty());
        assert!(list.iter().all(|d| !keep.starts_with(d)), "{list:?}");
        assert_eq!(remove_unused(&root, &list).unwrap(), list.len(), "{list:?}");
        assert!(keep.join("DSC_1.NEF").exists());
        assert!(unused_dirs(&root).unwrap().is_empty());
        assert!(root.join("PHOTOS/CLIENTS/2026/Projet Awa").exists());
        assert!(root.join("PHOTOS/MARIAGES").is_dir() && root.join("VIDEOS/PERSO").is_dir(), "les dossiers de base restent");
    }

    #[test]
    fn weekly_tree_and_placeholders() {
        let root = std::env::temp_dir().join("planche_drive_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        register_weekly(&root, "Baladeur 1");
        // 20 décembre : semaines 3 (15-21), 4 (22-28), 5 (29-31), pour 4 types x photo/vidéo.
        let n = ensure_tree(&root, 2026, 12, 20).unwrap();
        assert_eq!(n, 3 * 4 * 2);
        assert!(!root.join("PHOTOS/PERSO/2027").exists());
        // En fin de mois, la 1re semaine du mois suivant est préparée.
        assert_eq!(ensure_tree(&root, 2026, 12, 26).unwrap(), 8);
        let w = root.join("PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc");
        assert!(w.join("Client 4/01_RAW").is_dir());
        assert!(!root.join("PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 1 - 01 au 07 déc").exists());
        assert!(root.join("VIDEOS/MARIAGES/2027/01 - Janvier/Semaine 1 - 01 au 07 janv/Mariage 1/01_RUSHES").is_dir());
        // Rien n'est recréé la deuxième fois.
        assert_eq!(ensure_tree(&root, 2026, 12, 21).unwrap(), 0);
        // L'import prend « Client 1 ».
        let l = read_config(&root).unwrap().layout;
        assert_eq!(l.tree(), Tree::Semaine, "une disposition choisie n'est pas remigrée");
        let cat = &l.categories[1];
        let p = project_dir(&w, cat, "Kouamé Shooting", &l.photo_subdirs, l.placeholders > 0).unwrap();
        assert!(p.join("04_LIVRAISON").is_dir());
        assert!(!w.join("Client 1").exists());
        assert!(w.join("Client 2").exists());
        assert_eq!(shoot_parent(&root, &l, false, cat, "Awa", 2026, 12, 18), w);
    }

    #[test]
    fn client_date_tree_by_default() {
        let root = std::env::temp_dir().join("planche_day_tree_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let c = register(&root, "Baladeur J", "baladeur").unwrap();
        let l = c.layout;
        assert_eq!(l.tree(), Tree::Jour);
        assert_eq!((l.version, l.placeholders, l.raw_in_root), (LAYOUT_VERSION, 0, true));
        assert_eq!(l.photo_subdirs, ["02_SELECTION"]);
        assert_eq!(l.video_subdirs, ["02_MONTAGE", "03_ASSETS"]);
        // Rien n'est préparé à l'avance.
        assert_eq!(ensure_tree(&root, 2026, 12, 20).unwrap(), 0);
        assert!(!root.join("PHOTOS").exists());
        let cat = l.category("client").unwrap();
        let month = shoot_parent(&root, &l, false, &cat, "Awa", 2026, 12, 12);
        assert_eq!(month, root.join("PHOTOS/CLIENTS/2026/Décembre"));
        assert_eq!(shoot_parent(&root, &l, true, &cat, "Awa", 2026, 8, 1), root.join("VIDEOS/CLIENTS/2026/Août"));
        assert_eq!(layout_month_folder(&l, 12), "Décembre");
        assert_eq!(l.project_folder("Awa", 2026, 12, 12), "Awa - 12 décembre");
        // Un dossier vide « Client 1 » n'est pas repris : le projet a son propre dossier.
        fs::create_dir_all(month.join("Client 1")).unwrap();
        let p = project_dir(&month, &cat, &l.project_folder("Awa", 2026, 12, 12), &l.photo_subdirs, l.placeholders > 0).unwrap();
        assert_eq!(p, month.join("Awa - 12 décembre"));
        assert!(month.join("Client 1").is_dir());
        assert!(p.join("02_SELECTION").is_dir());
        assert_eq!(sub_dirs(&p).len(), 1, "aucun dossier de livraison dans le projet : les retouches vont à part");
        assert!(!root.join("PHOTOS RETOUCHEES").exists(), "le dossier à part n'est créé qu'à la première retouche");
        assert!(!p.join("01_RAW").exists() && !p.join("03_A_RETOUCHER").exists());
        // Les photos arrivent directement dans le projet.
        assert_eq!(l.media_dir(&p, false), p);
        assert_eq!(l.media_subdir(true), None);
        // Même nom : le dossier existant est repris.
        fs::write(p.join("DSC_1.NEF"), b"x").unwrap();
        assert_eq!(project_dir(&month, &cat, &l.project_folder("Awa - 12 décembre", 2026, 12, 12), &l.photo_subdirs, false).unwrap(), p);
        assert!(p.join("DSC_1.NEF").exists());
        // Arborescence par mois : « 12 - Décembre » directement.
        let m = Layout { tree: "mois".into(), ..l.clone() };
        assert_eq!(shoot_parent(&root, &m, false, &cat, "Awa", 2026, 12, 12), root.join("PHOTOS/CLIENTS/2026/12 - Décembre"));
        assert_eq!(m.project_folder("Awa", 2026, 12, 12), "Awa");
        // Ancienne disposition : fichiers dans le premier sous-dossier.
        let w = weekly_layout();
        assert_eq!(w.media_dir(&p, false), p.join("01_RAW"));
        assert_eq!(w.media_subdir(true), Some("01_RUSHES"));
    }

    #[test]
    fn project_folder_names() {
        assert_eq!(project_folder_name("Awa", 2026, 12, 5), "Awa - 05 décembre");
        assert_eq!(project_folder_name(" Mariage Kouamé & Ama ", 2026, 5, 16), "Mariage Kouamé & Ama - 16 mai");
        assert_eq!(project_folder_name("Awa", 2026, 8, 1), "Awa - 01 août");
        // Date déjà là (même date, ou une autre de la même forme) : pas doublée.
        assert_eq!(project_folder_name("Awa - 12 décembre", 2026, 12, 12), "Awa - 12 décembre");
        assert_eq!(project_folder_name("Awa - 5 décembre", 2026, 12, 12), "Awa - 5 décembre");
        // Date d'un autre mois : remplacée par celle du shooting (le dossier est rangé sous ce mois).
        assert_eq!(project_folder_name("Awa - 03 janvier", 2026, 12, 12), "Awa - 12 décembre");
        assert_eq!(project_folder_name("Awa - 31 novembre", 2026, 11, 12), "Awa - 12 novembre");
        // Autres écritures : jamais deux dates.
        assert_eq!(project_folder_name("Mariage Kouamé - 12 décembre 2026", 2026, 12, 12), "Mariage Kouamé - 12 décembre");
        assert_eq!(project_folder_name("Mariage Kouamé - 12 décembre 2025", 2026, 12, 12), "Mariage Kouamé - 12 décembre");
        assert_eq!(project_folder_name("Awa 12 décembre", 2026, 12, 12), "Awa - 12 décembre");
        assert_eq!(project_folder_name("Awa le 12 décembre", 2026, 12, 12), "Awa - 12 décembre");
        assert_eq!(project_folder_name("Awa - 5 déc", 2026, 12, 12), "Awa - 5 déc");
        assert_eq!(project_folder_name("Séance du 2023-02-02", 2023, 2, 2), "Séance - 02 février");
        // Sans tiret et pas le jour du shooting : ce n'est pas une date.
        assert_eq!(project_folder_name("Studio 8 mai", 2026, 12, 12), "Studio 8 mai - 12 décembre");
        // Bases qui ne sont pas des noms : la date est ajoutée.
        assert_eq!(project_folder_name("2026 - 12 décembre", 2026, 12, 12), "2026 - 12 décembre - 12 décembre");
        assert_eq!(project_folder_name("Awa - 40 décembre", 2026, 12, 12), "Awa - 40 décembre - 12 décembre");
        // Prénom qui est aussi un mois.
        assert_eq!(project_folder_name("Avril", 2026, 12, 12), "Avril - 12 décembre");
        assert_eq!(project_folder_name("Avril - 12 décembre", 2026, 12, 12), "Avril - 12 décembre");
        // Un tiret dans le nom n'est pas une date.
        assert_eq!(project_folder_name("Awa - 12 décembre (2)", 2026, 12, 21), "Awa - 12 décembre (2)");
        assert_eq!(project_folder_name("Shooting perso - Awa", 2026, 12, 21), "Shooting perso - Awa - 21 décembre");
        assert_eq!(project_folder_name("", 2026, 2, 30), "28 février");
    }

    fn write_raw(root: &Path, layout: &str) {
        let _ = fs::remove_dir_all(root);
        fs::create_dir_all(root.join(MARKER_DIR)).unwrap();
        let json = format!(r#"{{"id":"abc","name":"Vieux","role":"baladeur","created":1,"layout":{layout}}}"#);
        fs::write(marker_path(root), json).unwrap();
    }

    #[test]
    fn old_config_is_migrated_without_touching_folders() {
        let root = std::env::temp_dir().join("planche_migrate_test");
        write_raw(&root, r#"{"photos":"PHOTOS","videos":"VIDEOS","categories":[{"key":"client","folder":"CLIENTS","prefix":"Client"}],
            "weekly":true,"placeholders":4,"photoSubdirs":["01_RAW","02_SELECTION","03_A_RETOUCHER","04_LIVRAISON"],"videoSubdirs":["01_RUSHES","02_MONTAGE","03_EXPORT"]}"#);
        let old = root.join("PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/Client 1/01_RAW");
        fs::create_dir_all(&old).unwrap();
        let c = read_config(&root).unwrap();
        assert_eq!(c.layout.tree(), Tree::Nom);
        assert_eq!((c.layout.version, c.layout.placeholders, c.layout.raw_in_root, c.layout.weekly), (LAYOUT_VERSION, 0, false, false));
        assert_eq!(c.layout.photo_subdirs, ["RAW", "SELECTION", "TIF", "JPEG"]);
        assert_eq!(c.layout.video_subdirs, ["RUSHES", "MONTAGE", "EXPORTS"]);
        assert_eq!((c.layout.photo_exports.as_str(), c.layout.video_exports.as_str()), ("PHOTOS RETOUCHEES", "VIDEOS EXPORTEES"));
        assert_eq!(c.layout.categories.len(), 1, "le reste de la fiche est gardé");
        // Fiche réécrite sur le disque.
        let raw: serde_json::Value = serde_json::from_str(&fs::read_to_string(marker_path(&root)).unwrap()).unwrap();
        assert_eq!(raw["layout"]["version"], LAYOUT_VERSION);
        assert_eq!(raw["layout"]["photoExports"], "PHOTOS RETOUCHEES");
        assert_eq!(raw["layout"]["tree"], "nom");
        assert_eq!(raw["layout"]["rawInRoot"], false);
        assert_eq!(raw["id"], "abc");
        // Aucun dossier déplacé ni supprimé.
        assert!(old.is_dir());
        assert!(!root.join("CLIENTS").exists());
        // Une fiche à jour (choix « semaine » enregistré ensuite) n'est plus modifiée.
        let mut c2 = c.clone();
        c2.layout.tree = "semaine".into();
        write_config(&root, &c2).unwrap();
        assert_eq!(read_config(&root).unwrap().layout.tree(), Tree::Semaine);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn migration_variants() {
        let root = std::env::temp_dir().join("planche_migrate_v2_test");
        // Toutes les anciennes fiches, même avec un choix fait en version 3 ou 4 : par nom, plus de mois.
        for old in [
            r#"{"photos":"PHOTOS","videos":"VIDEOS","tree":"jour","version":2,"placeholders":0,"photoSubdirs":[],"videoSubdirs":[]}"#,
            r#"{"tree":"semaine","version":3,"rawInRoot":false,"placeholders":4,"photoSubdirs":["01_RAW","02_SELECTION"],"videoSubdirs":["01_RUSHES"]}"#,
            r#"{"tree":"jour","version":4,"rawInRoot":true,"photoSubdirs":["02_SELECTION"],"videoSubdirs":["02_MONTAGE","03_ASSETS"]}"#,
            r#"{"weekly":true}"#,
        ] {
            write_raw(&root, old);
            let l = read_config(&root).unwrap().layout;
            let want = Layout::by_names();
            assert_eq!((l.tree(), l.version, l.raw_in_root, l.placeholders), (Tree::Nom, LAYOUT_VERSION, false, 0), "{old}");
            assert_eq!((&l.photo_subdirs, &l.video_subdirs), (&want.photo_subdirs, &want.video_subdirs));
        }
        // PERSO devient MODELES ; un nom choisi par le photographe reste.
        write_raw(&root, r#"{"version":4,"photos":"Mes photos","categories":[{"key":"perso","folder":"PERSO","prefix":"Projet"},{"key":"mariage","folder":"WEDDING","prefix":"Mariage"}]}"#);
        let l = read_config(&root).unwrap().layout;
        assert_eq!((l.category("perso").unwrap().folder.as_str(), l.category("mariage").unwrap().folder.as_str(), l.photos.as_str()), ("MODELES", "WEDDING", "Mes photos"));
        assert_eq!(l.before_names().category("perso").unwrap().folder, "PERSO");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn folders_by_name() {
        let root = std::env::temp_dir().join(format!("planche_par_nom_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("CLIENTS/awa")).unwrap();
        let l = Layout::by_names();
        let at = |video: bool, cat: &str, name: &str, d: u32| {
            shoot_dir(&root, &l, video, &l.category(cat).unwrap(), name, 2026, 12, d).strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/")
        };
        // Ni année ni mois ; le dossier déjà là garde son écriture ; photos et vidéos sous la même personne.
        assert_eq!(at(false, "client", "Awa - 12 décembre", 12), "CLIENTS/awa/PHOTOS/Shooting 1");
        assert_eq!(at(true, "client", "Awa", 12), "CLIENTS/awa/VIDEOS/Tournage 1");
        assert_eq!(at(false, "perso", "Lyne", 12), "MODELES/Lyne/PHOTOS/Shooting 1");
        assert_eq!(at(false, "mariage", "Stella et Marc", 12), "MARIAGES/Stella et Marc/PHOTOS/Shooting 1");
        assert_eq!(at(true, "mariage", "Stella et Marc", 12), "MARIAGES/Stella et Marc/VIDEOS/Tournage 1");
        assert_eq!(at(false, "evenement", "", 12), "EVENEMENTS/Sans nom/PHOTOS/Shooting 1");
        assert_eq!(at(false, "mariage", "Mariage de Stella et Marc", 12), "MARIAGES/Stella et Marc/PHOTOS/Shooting 1");
        assert_eq!(at(false, "mariage", "Mariage du 12-12-2026", 12), "MARIAGES/Sans nom/PHOTOS/Shooting 1");
        fs::create_dir_all(root.join("MODELES/Inès/PHOTOS/Shooting 1/RAW")).unwrap();
        assert_eq!(at(false, "perso", "ines", 12), "MODELES/Inès/PHOTOS/Shooting 1", "préparé, encore vide");
        // Une autre carte du même jour rejoint le même shooting ; un autre jour fait le suivant.
        let one = root.join("CLIENTS/awa/PHOTOS/Shooting 1");
        fs::create_dir_all(&one).unwrap();
        crate::projects::save(&one, &crate::projects::Project { id: "a".into(), shoot_date: "2026-12-12".into(), ..Default::default() }).unwrap();
        assert_eq!(at(false, "client", "Awa", 12), "CLIENTS/awa/PHOTOS/Shooting 1");
        assert_eq!(at(false, "client", "Awa", 20), "CLIENTS/awa/PHOTOS/Shooting 2");
        // Où est-on ?
        let who = |p: &str| l.named_shoot(p.split('/')).map(|(c, v)| (c, v));
        assert_eq!(who("MODELES/Lyne/PHOTOS/Shooting 3 - DOT/RAW"), Some(("perso".into(), false)));
        assert_eq!(who("mariages/Stella/Vidéos/Tournage 1"), Some(("mariage".into(), true)));
        for no in ["CLIENTS/Awa/PHOTOS", "CLIENTS/Awa/PHOTOS/Shooting", "CLIENTS/Awa/RAW/Shooting 1", "Divers/Awa/PHOTOS/Shooting 1"] {
            assert_eq!(who(no), None, "{no}");
        }
        // Un nouveau disque : rien n'est préparé d'avance.
        write_config(&root, &DriveConfig { id: "x".into(), name: "B".into(), role: "baladeur".into(), layout: l.clone(), created: 1, habits: Vec::new() }).unwrap();
        assert_eq!(ensure_tree(&root, 2026, 12, 20).unwrap(), 0);
        assert_eq!(named_shoot_of(&one.join("RAW")).map(|x| (x.0, x.2)), Some((one.clone(), false)));
        // Un vieux shooting vide est proposé au ménage, jamais un dossier « pas concerné ».
        fs::create_dir_all(root.join("CLIENTS/awa/PHOTOS/Pas concerné")).unwrap();
        assert!(unused_dirs(&root).unwrap().iter().all(|d| !d.contains("concern")));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn marked_folders_are_off_limits() {
        for n in ["PHOTOS RETOUCHEES - PAS CONCERNÉ", "pas concerné", "Pas  concernee", "MES JPEG (Pas concerné)", "non concernés"] {
            assert!(off_limits_name(n), "{n}");
        }
        for n in ["PHOTOS RETOUCHEES", "Concerné", "Concert", "Pascal"] {
            assert!(!off_limits_name(n), "{n}");
        }
        let root = std::env::temp_dir().join(format!("planche_marques_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("Stella/retouches pas concerné")).unwrap();
        fs::create_dir_all(root.join("Awa")).unwrap();
        assert!(check_off_limits(&[root.join("Stella/retouches pas concerné/a.jpg")]).unwrap_err().contains("pas concerné"));
        assert!(check_off_limits(&[root.join("Stella")]).unwrap_err().contains("« Stella » contient"));
        assert!(check_off_limits(&[root.join("Awa")]).is_ok());
        let _ = fs::remove_dir_all(&root);
    }

    /// Vieillit un dossier d'un mois ; faux si le système ne le permet pas.
    fn set_old(p: &Path) -> bool {
        let t = std::time::SystemTime::now() - std::time::Duration::from_secs(30 * 86_400);
        fs::File::open(p).and_then(|f| f.set_modified(t)).is_ok() && !recent_project(&Layout::default(), p)
    }

    #[test]
    fn cleanup_keeps_work_folders_and_new_projects() {
        let root = std::env::temp_dir().join("planche_cleanup_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        register(&root, "B", "baladeur").unwrap();
        let month = root.join("PHOTOS/CLIENTS/2026/Décembre");
        // Projet rempli : ses 02_SELECTION / 04_LIVRAISON (ancien rangement) vides restent, 03_A_RETOUCHER et 01_RAW vides partent.
        let full = month.join("Awa - 12 décembre");
        for s in ["02_SELECTION", "04_LIVRAISON", "03_A_RETOUCHER", "01_RAW", "Sélection"] {
            fs::create_dir_all(full.join(s)).unwrap();
        }
        fs::write(full.join("DSC_1.NEF"), b"x").unwrap();
        // Projet créé aujourd'hui, encore vide : gardé (et le mois qui le contient aussi).
        let fresh = month.join("Koffi - 20 décembre");
        fs::create_dir_all(fresh.join("02_SELECTION")).unwrap();
        fs::create_dir_all(fresh.join("04_LIVRAISON")).unwrap();
        let fresh_month = root.join("PHOTOS/MARIAGES/2027/Janvier/Mariage Ama - 03 janvier");
        fs::create_dir_all(&fresh_month).unwrap();
        // Vidéo : 02_MONTAGE, 03_ASSETS et l'ancien 03_EXPORT vides gardés, 01_RUSHES vide proposé.
        let vid = root.join("VIDEOS/CLIENTS/2026/Décembre/Awa - 12 décembre");
        for s in ["02_MONTAGE", "03_ASSETS", "03_EXPORT", "01_RUSHES"] {
            fs::create_dir_all(vid.join(s)).unwrap();
        }
        fs::write(vid.join("C0001.MP4"), b"x").unwrap();
        // Restes vides : dossiers préparés, semaines, jours, mois.
        let week = root.join("PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc");
        for s in ["01_RAW", "02_SELECTION", "03_A_RETOUCHER", "04_LIVRAISON"] {
            fs::create_dir_all(week.join("Client 1").join(s)).unwrap();
        }
        let day = month.join("15 décembre");
        fs::create_dir_all(&day).unwrap();
        let empty_month = root.join("PHOTOS/PERSO/2026/Novembre");
        fs::create_dir_all(&empty_month).unwrap();
        // Vieux projet vide (créé il y a un mois) : proposé.
        let stale = root.join("PHOTOS/PERSO/2025/Mars/Yao - 02 mars");
        fs::create_dir_all(&stale).unwrap();
        let aged = set_old(&stale);
        // Vieux projet vide avec ses dossiers de travail : ni lui, ni son mois, ni son année, ni
        // 02_SELECTION / 04_LIVRAISON (photos parties sur l'archive, la sélection reste à faire).
        let stale_work = root.join("PHOTOS/EVENEMENTS/2025/Mars/Ama - 03 mars");
        fs::create_dir_all(stale_work.join("02_SELECTION")).unwrap();
        fs::create_dir_all(stale_work.join("04_LIVRAISON")).unwrap();
        let aged_work = set_old(&stale_work);
        // Client créé à la main dans une ancienne semaine : la semaine (nom de l'application) n'est pas
        // proposée en bloc, seulement le dossier du client (que la fenêtre du démarrage écarte).
        let hand_week = root.join("PHOTOS/MARIAGES/2025/03 - Mars/Semaine 3 - 15 au 21 mars");
        let hand = hand_week.join("Kouamé");
        fs::create_dir_all(hand.join("01_RAW")).unwrap();
        set_old(&hand);
        let list = unused_dirs(&root).unwrap();
        let has = |p: &Path| list.iter().any(|d| Path::new(d) == p);
        assert!(has(&full.join("03_A_RETOUCHER")) && has(&full.join("01_RAW")), "{list:?}");
        assert!(has(&vid.join("01_RUSHES")), "{list:?}");
        assert!(has(&root.join("PHOTOS/CLIENTS/2026/12 - Décembre")), "{list:?}");
        let gone_ok = |p: &Path| list.iter().any(|d| p.starts_with(d));
        assert!(has(&day) && gone_ok(&empty_month), "{list:?}");
        assert_eq!(gone_ok(&stale), aged, "{list:?}");
        assert!(has(&hand) && !gone_ok(&hand_week), "{list:?}");
        if aged_work {
            assert!(!list.iter().any(|d| stale_work.starts_with(d) || Path::new(d).starts_with(&stale_work)), "{list:?}");
        }
        // Même demandés, ces dossiers ne sont pas effacés.
        let asked = vec![root.join("PHOTOS/EVENEMENTS/2025").to_string_lossy().into_owned(), hand_week.to_string_lossy().into_owned()];
        assert_eq!(remove_unused(&root, &asked).unwrap(), 1, "la semaine (client vide sans travail) part, pas l'année");
        assert!(stale_work.join("02_SELECTION").is_dir() && stale_work.join("04_LIVRAISON").is_dir());
        fs::create_dir_all(hand.join("01_RAW")).unwrap();
        for keep in [full.join("02_SELECTION"), full.join("04_LIVRAISON"), full.join("Sélection"), fresh.clone(), fresh_month.clone(), vid.join("02_MONTAGE"), vid.join("03_ASSETS"), vid.join("03_EXPORT")] {
            assert!(!gone_ok(&keep), "{} proposé : {list:?}", keep.display());
        }
        // Le ménage refuse aussi ce qu'on ne propose pas, même demandé.
        let asked = vec![full.join("02_SELECTION").to_string_lossy().into_owned(), fresh.to_string_lossy().into_owned()];
        assert_eq!(remove_unused(&root, &asked).unwrap(), 0);
        assert_eq!(remove_unused(&root, &list).unwrap(), list.len());
        assert!(full.join("DSC_1.NEF").exists() && full.join("02_SELECTION").is_dir() && fresh.join("04_LIVRAISON").is_dir());
        assert!(fresh_month.is_dir() && vid.join("C0001.MP4").exists());
        assert!(!week.exists() && !day.exists() && stale.exists() != aged);
        assert!(stale_work.join("02_SELECTION").is_dir() && stale_work.join("04_LIVRAISON").is_dir());
        // Restent seulement les parents vidés à ce tour (proposés au tour suivant).
        let again = unused_dirs(&root).unwrap();
        assert!(again.iter().all(|d| hand_week.starts_with(d) || stale.starts_with(d)), "{again:?}");
        let _ = fs::remove_dir_all(&root);
    }

    /// Retouches et exports hors du projet ; mariages et événements par client.
    #[test]
    fn exports_apart_and_weddings_by_client() {
        let l = Layout::default();
        assert_eq!((l.photo_subdirs.join(","), l.video_subdirs.join(",")), ("02_SELECTION".to_string(), "02_MONTAGE,03_ASSETS".to_string()));
        let at = |video: bool, cat: &str, name: &str| {
            let c = l.category(cat).unwrap();
            shoot_parent(Path::new(""), &l, video, &c, name, 2026, 12, 12).join(l.folder_for(cat, name, 2026, 12, 12)).to_string_lossy().replace('\\', "/")
        };
        assert_eq!(at(false, "mariage", "Stella"), "PHOTOS/MARIAGES/2026/Stella");
        assert_eq!(at(true, "evenement", "Stella"), "VIDEOS/EVENEMENTS/2026/Stella");
        assert_eq!(at(false, "client", "Awa"), "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre");
        assert_eq!(at(false, "perso", "Lyne"), "PHOTOS/PERSO/Lyne/2026/Lyne - 12 décembre");
        // Un nom qui serait pris pour un mois ou un type garde sa date.
        assert_eq!(at(false, "mariage", "Avril"), "PHOTOS/MARIAGES/2026/Avril - 12 décembre");
        assert_eq!(at(false, "mariage", "Mariage"), "PHOTOS/MARIAGES/2026/Mariage - 12 décembre");
        let e = |v: bool, n: &str| l.export_rel(v, n, 2026, 12, 12).to_string_lossy().replace('\\', "/");
        assert_eq!(e(false, "Stella"), "PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre");
        assert_eq!(e(true, "Awa - 12 décembre"), "VIDEOS EXPORTEES/2026/Décembre/Awa - 12 décembre");
        for n in ["04_LIVRAISON", "03_EXPORT", "Retouches", "Livraison HD", "Final"] {
            assert!(is_export_subdir(n), "{n}");
        }
        for n in ["02_SELECTION", "02_MONTAGE", "03_ASSETS", "03_A_RETOUCHER", "Final Cut"] {
            assert!(!is_export_subdir(n), "{n}");
        }
    }
}

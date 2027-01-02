//! Sélection client en ligne : Sixtine Studio 8 met des JPEG légers (avec filigrane) sur le petit
//! serveur Cloudflare du studio, le client choisit ses photos depuis un lien, et Sixtine Studio 8
//! copie les originaux choisis dans le dossier « Sélection » du projet.

use crate::captureone::is_selection;
use crate::export::{render_jpeg, Watermark};
use crate::files::Progress;
use crate::projects;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Deserialize, Clone, Debug)]
pub struct Cfg {
    pub url: String,
    pub token: String,
}

impl Cfg {
    fn base(&self) -> Result<String, String> {
        let u = self.url.trim().trim_end_matches('/');
        if !u.starts_with("https://") && !u.starts_with("http://localhost") && !u.starts_with("http://127.0.0.1") {
            return Err("adresse du serveur de sélection manquante (Réglages → Sélection en ligne)".into());
        }
        if self.token.trim().is_empty() {
            return Err("clé du serveur de sélection manquante (Réglages → Sélection en ligne)".into());
        }
        Ok(u.to_string())
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Gallery {
    pub id: String,
    pub url: String,
    pub published: u64,
    pub count: u32,
    pub pin: String,
    pub expires: u64,
    /// Nom en ligne -> chemin de l'original (relatif au projet si possible).
    pub files: BTreeMap<String, String>,
    pub applied_at: Option<u64>,
    pub applied_count: u32,
    /// Photos choisies par le client à la dernière récupération (noms en ligne) : signalées dans
    /// leur dossier d'origine.
    pub picked: Vec<String>,
    /// Coups de cœur et petites notes du client (noms en ligne).
    pub notes: BTreeMap<String, Remark>,
    /// Album de livraison : occasion et textes choisis.
    pub theme: String,
    /// Dessin fait par Claude pour cet album (voir album_art.rs), ou rien.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub design: Option<crate::album_art::Design>,
    pub message: String,
    pub thanks: String,
    /// Date écrite sur la couverture.
    pub date: String,
    /// Photo de couverture (nom en ligne).
    pub cover: String,
    /// Album : fin du téléchargement en haute définition (0 = sans fin) ; l'album reste visible ensuite.
    pub until: u64,
    /// Album à solder : le client regarde (photos réduites), sans pouvoir télécharger.
    pub locked: bool,
    /// Jours de téléchargement, comptés à partir du solde (0 = sans limite).
    pub days: u32,
    /// Reste à payer, en FCFA (0 = non dit au client).
    pub due: u64,
    /// Vidéos de l'album, en plus des `count` photos ; elles sont aussi dans `files`.
    pub videos: u32,
    /// Espace du client où cet album est rangé (« awa-kone-k7mq2x »), son lien, et la séance qu'il y compte.
    pub space: String,
    pub space_url: String,
    pub visit: String,
}

/// L'espace d'un client, et la carte de fidélité du studio (`every` : 0 = pas de carte).
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Space {
    pub slug: String,
    pub url: String,
    pub name: String,
    pub visits: u32,
    pub at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Loyalty {
    pub every: u32,
    pub gift: String,
    pub phone: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub list: Vec<Space>,
}

/// Ce que le client dit d'une photo.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Remark {
    pub love: bool,
    pub text: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Selection {
    pub notes: BTreeMap<String, Remark>,
    pub picked: Vec<String>,
    pub validated: bool,
    pub updated: u64,
    pub comment: String,
    pub opened: u64,
    pub validated_at: Option<u64>,
    /// Album de livraison : photos téléchargées en entier (noms en ligne) ; `downloaded` : quand toutes l'ont été.
    pub got: Vec<String>,
    pub downloaded: Option<u64>,
    /// Le client demande à garder son album en ligne après la date.
    pub keep: Option<u64>,
    /// Album à solder : toujours verrouillé ? `claimed` : le client dit avoir payé ; `paid` : Wave le confirme, l'album s'est ouvert seul.
    pub locked: Option<bool>,
    pub until: u64,
    pub claimed: Option<u64>,
    pub paid: Option<u64>,
    pub paid_sum: u64,
}

/// Album de livraison : la première photo est la couverture.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AlbumReq {
    pub project: String,
    pub files: Vec<String>,
    pub client: String,
    pub date: String,
    pub studio: String,
    pub message: String,
    pub thanks: String,
    pub pin: String,
    /// Téléchargement possible pendant ce nombre de jours (0 = sans limite). L'album, lui, reste visible.
    pub days: u32,
    /// Espace en ligne que le studio accepte d'utiliser, en Go (au-delà de 10 Go, Cloudflare fait payer).
    #[serde(default)]
    pub max_go: u64,
    /// Occasion : « noel », « mariage », « anniversaire », « naissance », ou rien.
    #[serde(default)]
    pub theme: String,
    #[serde(default)]
    pub design: Option<crate::album_art::Design>,
    /// Pas encore soldé : le client ne reçoit que des photos réduites, avec ce filigrane si le studio en veut un.
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub mark: Option<crate::export::Watermark>,
    /// Reste à payer (FCFA), lien Wave et numéro du studio, montrés au client.
    #[serde(default)]
    pub due: u64,
    #[serde(default)]
    pub wave: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub videos: Vec<Film>,
}

/// Une vidéo à livrer, mesurée par l'application ; `poster` : son image fixe (JPEG).
#[derive(Deserialize, Clone, Debug)]
pub struct Film {
    pub path: String,
    pub w: u32,
    pub h: u32,
    /// Durée, en secondes.
    pub d: f64,
    pub poster: Vec<u8>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
pub struct Usage {
    pub used: u64,
    pub free: u64,
    /// Le serveur sait demander à Wave si le client a payé.
    #[serde(default)]
    pub wave: bool,
    /// Version de la page des albums en ligne (7 : le dessin animé, différent pour chaque client ; 8 : les vidéos).
    #[serde(default)]
    pub album: u32,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PublishReq {
    pub project: String,
    pub files: Vec<String>,
    pub title: String,
    #[serde(default)]
    pub studio: String,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub target: u32,
    /// None : PIN inchangé ; "" : pas de PIN.
    pub pin: Option<String>,
    pub max_edge: u32,
    pub quality: u8,
    pub watermark: Option<Watermark>,
    /// Durée de vie de la galerie en jours (0 = sans limite).
    #[serde(default)]
    pub expires_days: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishReport {
    pub gallery: Gallery,
    pub uploaded: usize,
    pub failed: Vec<(String, String)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyReport {
    pub copied: usize,
    pub already: usize,
    pub missing: Vec<String>,
    pub dest: String,
}

fn http() -> Result<reqwest::blocking::Client, String> {
    http_for(120)
}

fn http_for(secs: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(secs))
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())
}

fn check(r: reqwest::Result<reqwest::blocking::Response>) -> Result<reqwest::blocking::Response, String> {
    let r = r.map_err(|e| format!("connexion impossible au serveur de sélection : {e}"))?;
    if r.status().is_success() {
        return Ok(r);
    }
    let st = r.status();
    let msg = r.json::<serde_json::Value>().ok().and_then(|v| v["error"].as_str().map(String::from)).unwrap_or_default();
    Err(match st.as_u16() {
        401 => "clé du serveur de sélection refusée (Réglages → Sélection en ligne)".into(),
        404 if msg.contains("galerie introuvable") => "la galerie n'existe plus en ligne (expirée ou supprimée)".into(),
        413 => "photo trop lourde pour le serveur de sélection".into(),
        _ => format!("serveur de sélection : erreur {st} {msg}"),
    })
}

/// Code secret de la galerie : 16 caractères, impossible à deviner.
fn new_id() -> Result<String, String> {
    const A: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(|e| e.to_string())?;
    Ok(b.iter().map(|x| A[*x as usize % A.len()] as char).collect())
}

fn safe_name(stem: &str) -> String {
    let s: String = stem.chars().map(|c| if c == '/' || c == '\\' || c.is_control() { '_' } else { c }).collect();
    let s = s.trim().chars().take(150).collect::<String>();
    if s.is_empty() { "photo".into() } else { s }
}

fn rel(root: &Path, f: &Path) -> String {
    f.strip_prefix(root).map(|r| r.to_string_lossy().replace('\\', "/")).unwrap_or_else(|_| f.to_string_lossy().into_owned())
}

fn abs(root: &Path, r: &str) -> PathBuf {
    let p = Path::new(r);
    if p.is_absolute() { p.to_path_buf() } else { root.join(r) }
}

pub fn ping(cfg: &Cfg) -> Result<(), String> {
    let base = cfg.base()?;
    check(http()?.get(format!("{base}/api/admin/ping")).bearer_auth(cfg.token.trim()).send()).map(|_| ())
}

/// Rapports d'erreur (rapports.rs), vers le serveur du studio. Un serveur pas encore à jour répond « Espace client » :
/// ce n'est pas reçu.
pub fn envoyer_rapports(cfg: &Cfg, lot: &serde_json::Value) -> Result<(), String> {
    let base = cfg.base()?;
    let r: serde_json::Value = check(http_for(30)?.post(format!("{base}/rapports")).bearer_auth(cfg.token.trim()).json(lot).send())?.json().map_err(|_| "le serveur du studio ne connaît pas encore les rapports")?;
    if r["ok"] == true { Ok(()) } else { Err("rapports non reçus".into()) }
}

/// Une photo de la galerie (`files` : le fichier, ou le RAW et son JPEG) telle que le client la verra.
pub fn preview(files: &[String], max_edge: u32, quality: u8, wm: Option<&Watermark>) -> Result<Vec<u8>, String> {
    let (_, show) = pairs(files).into_iter().next().ok_or("aucune photo")?;
    crate::export::preview_jpeg(&show, max_edge, quality, wm)
}

pub fn publish(app: Option<&AppHandle>, cfg: &Cfg, req: PublishReq) -> Result<PublishReport, String> {
    let base = cfg.base()?;
    let root = PathBuf::from(&req.project);
    let mut proj = projects::load(&root).ok_or("projet introuvable (.planche.json)")?;
    // Aucune photo choisie : celles du shooting (01_RAW s'il existe, sinon le dossier du projet).
    let req = if req.files.is_empty() { PublishReq { files: source_photos(&root), ..req } } else { req };
    if req.files.is_empty() {
        return Err("aucune photo à envoyer".into());
    }
    let client = http()?;
    let mut g = proj.gallery.clone().unwrap_or_default();
    let erased = !g.id.is_empty() && !g.files.is_empty() && gone(&client, &base, cfg, &g.id)?;
    if erased {
        // Galerie effacée en ligne entre-temps (expirée) : tout est renvoyé.
        g.files.clear();
    }
    // Envoi précédent coupé : ses photos sont déjà en ligne, elles ne repartent pas. Une autre taille, un autre
    // filigrane ou un autre serveur : on recommence.
    let look = format!("{base} {erased} {} {} {:?}", req.max_edge, req.quality, req.watermark);
    let mut cut = proj.gallery_try.take().filter(|t| resumable(t, &g.id, &look, projects::now())).unwrap_or_else(|| Gallery { theme: look, published: projects::now(), ..Default::default() });
    if g.id.is_empty() {
        g.id = if cut.id.is_empty() { new_id()? } else { cut.id.clone() };
    }
    cut.id = g.id.clone();
    g.files.extend(cut.files.clone());
    let keep = |t: &Gallery| {
        if let Some(mut p) = projects::load(&root) {
            p.gallery_try = Some(t.clone());
            let _ = projects::save(&root, &p);
        }
    };
    keep(&cut);
    // Noms en ligne : nom du fichier d'origine (sans extension) + .jpg, sans doublon.
    let by_rel: BTreeMap<String, String> = g.files.iter().map(|(n, r)| (r.clone(), n.clone())).collect();
    let mut taken = HashSet::new();
    let mut plan: Vec<(String, PathBuf, PathBuf, bool)> = Vec::new(); // (nom, original, image à montrer, déjà en ligne)
    for (src, show) in pairs(&req.files) {
        let r = rel(&root, &src);
        if let Some(n) = by_rel.get(&r).filter(|n| !taken.contains(*n)) {
            taken.insert(n.clone());
            plan.push((n.clone(), src, show, true));
            continue;
        }
        let stem = safe_name(&src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default());
        let mut name = format!("{stem}.jpg");
        let mut i = 2;
        while taken.contains(&name) || g.files.get(&name).is_some_and(|x| *x != r) {
            name = format!("{stem}-{i}.jpg");
            i += 1;
        }
        taken.insert(name.clone());
        plan.push((name, src, show, false));
    }

    let total = plan.len();
    let next = AtomicUsize::new(0);
    let done = AtomicUsize::new(0);
    let failed = Mutex::new(Vec::new());
    let sizes = Mutex::new(BTreeMap::<String, (u32, u32)>::new());
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 4);
    let job = crate::files::job();
    std::thread::scope(|sc| {
        for _ in 0..threads {
            sc.spawn(|| loop {
                crate::files::set_job(&job);
                let i = next.fetch_add(1, Ordering::SeqCst);
                if i >= total {
                    break;
                }
                let (name, src, show, online) = &plan[i];
                if !*online {
                    let res = render_jpeg(show, Some(req.max_edge), req.quality, req.watermark.as_ref()).and_then(|(buf, w, h)| {
                        let url = format!("{base}/api/admin/g/{}/img/{}", g.id, urlencode(name));
                        // Deux essais : les connexions mobiles coupent parfois.
                        let mut last = Ok(());
                        for _ in 0..2 {
                            last = check(client.put(&url).bearer_auth(cfg.token.trim()).header("content-type", "image/jpeg").body(buf.clone()).send()).map(|_| ());
                            if last.is_ok() {
                                break;
                            }
                        }
                        last.map(|_| (w, h))
                    });
                    match res {
                        Ok(wh) => {
                            sizes.lock().unwrap().insert(name.clone(), wh);
                        }
                        Err(e) => failed.lock().unwrap().push((i, src.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(), e)),
                    }
                }
                let d = done.fetch_add(1, Ordering::SeqCst) + 1;
                if let Some(app) = app {
                    let _ = app.emit("copy-progress", Progress::new(d, total, name.clone()));
                }
            });
        }
    });
    let mut failed = failed.into_inner().unwrap();
    failed.sort();
    let sizes = sizes.into_inner().unwrap();
    if failed.len() == total {
        return Err(failed.first().map(|f| f.2.clone()).unwrap_or_default());
    }
    let failed_idx: HashSet<usize> = failed.iter().map(|f| f.0).collect();
    let failed: Vec<(String, String)> = failed.into_iter().map(|(_, n, e)| (n, e)).collect();
    let mut files = BTreeMap::new();
    let mut photos = Vec::new();
    for (i, (name, src, _, _)) in plan.iter().enumerate() {
        if failed_idx.contains(&i) {
            continue;
        }
        let (w, h) = sizes.get(name).copied().unwrap_or((0, 0));
        photos.push(serde_json::json!({ "n": name, "w": w, "h": h }));
        files.insert(name.clone(), rel(&root, src));
    }
    if !sizes.is_empty() {
        cut.files.extend(sizes.keys().map(|n| (n.clone(), files[n].clone())));
        keep(&cut);
    }
    let expires = if req.expires_days > 0 { projects::now() + req.expires_days as u64 * 86_400_000 } else { 0 };
    let mut m = serde_json::json!({
        "title": req.title, "studio": req.studio, "message": req.message,
        "target": req.target, "photos": photos, "expires": expires,
    });
    if let Some(pin) = &req.pin {
        m["pin"] = serde_json::Value::String(pin.trim().to_string());
    }
    check(client.put(format!("{base}/api/admin/g/{}/manifest", g.id)).bearer_auth(cfg.token.trim()).json(&m).send())
        .map_err(|e| if cut.files.is_empty() { e } else { format!("{e}. Réessayez : seules les photos manquantes repartiront.") })?;

    g.url = format!("{}/g/{}", shown(cfg).unwrap_or_else(|_| base.clone()), g.id);
    g.published = projects::now();
    g.count = files.len() as u32;
    g.files = files;
    g.expires = expires;
    if let Some(pin) = &req.pin {
        g.pin = pin.trim().to_string();
    }
    // Le projet est relu juste avant l'écriture : un autre changement fait pendant l'envoi est gardé.
    proj = projects::load(&root).unwrap_or(proj);
    proj.gallery = Some(g.clone());
    proj.gallery_try = None;
    // Le même nombre que sur la page du client, sinon le message à envoyer dirait autre chose.
    proj.deliver_count = (req.target > 0).then_some(req.target);
    projects::save(&root, &proj)?;
    Ok(PublishReport { gallery: g, uploaded: sizes.len(), failed })
}

/// L'envoi coupé `t` peut-il continuer ? `published` : son début ; le serveur efface à 7 jours les envois abandonnés.
fn resumable(t: &Gallery, id: &str, look: &str, now: u64) -> bool {
    (id.is_empty() || t.id == id) && t.theme == look && now.saturating_sub(t.published) < 6 * 86_400_000
}

/// Les espaces des clients et la carte du studio. Erreur si la page en ligne est plus ancienne.
pub fn spaces(cfg: &Cfg) -> Result<Loyalty, String> {
    let base = cfg.base()?;
    check(http_for(30)?.get(format!("{base}/api/admin/c")).bearer_auth(cfg.token.trim()).send())?.json().map_err(|e| e.to_string())
}

pub fn save_loyalty(cfg: &Cfg, card: &Loyalty) -> Result<(), String> {
    let base = cfg.base()?;
    check(http_for(30)?.put(format!("{base}/api/admin/studio")).bearer_auth(cfg.token.trim()).json(card).send()).map(|_| ())
}

/// L'adresse au nom du studio si elle répond (cloud/facade), sinon celle des réglages.
fn shown(cfg: &Cfg) -> Result<String, String> {
    static KNOWN: Mutex<Option<(String, String)>> = Mutex::new(None);
    let base = cfg.base()?;
    if let Some((b, home)) = &*KNOWN.lock().unwrap() {
        if *b == base { return Ok(home.clone()); }
    }
    let client = http_for(15)?;
    let ping: serde_json::Value = check(client.get(format!("{base}/api/admin/ping")).bearer_auth(cfg.token.trim()).send())?.json().unwrap_or_default();
    let home = ping["home"].as_str().filter(|h| h.starts_with("https://")).unwrap_or(&base).to_string();
    if home == base { return Ok(base); }
    let answers = client.get(format!("{home}/api/hello")).send().ok().and_then(|r| r.json::<serde_json::Value>().ok()).is_some_and(|v| v["ok"] == true);
    if !answers { return Ok(base); }
    *KNOWN.lock().unwrap() = Some((base, home.clone()));
    Ok(home)
}

/// La séance d'un album : deux envois du même projet n'en font qu'une.
fn visit_of(p: &projects::Project) -> String {
    let own = || if p.album_of.is_empty() { None } else { projects::load(Path::new(&p.album_of)).map(|o| o.id) };
    p.album.as_ref().map(|g| g.visit.clone()).filter(|v| !v.is_empty()).or_else(own).filter(|v| !v.is_empty())
        .or_else(|| Path::new(&p.album_of).file_name().map(|n| n.to_string_lossy().into_owned()))
        .unwrap_or_else(|| p.id.clone())
}

/// Range ces albums déjà en ligne dans l'espace du client : `slug` connu, ou vide pour en ouvrir un nouveau à ce nom.
pub fn space_add(cfg: &Cfg, albums: &[String], slug: &str, name: &str) -> Result<Space, String> {
    let (base, home) = (cfg.base()?, shown(cfg)?);
    let mut list = Vec::new();
    for a in albums {
        let (root, p, mut g) = album_of(a)?;
        g.visit = visit_of(&p);
        list.push((root, p, g));
    }
    let add: Vec<_> = list.iter().map(|(_, _, g)| serde_json::json!({ "id": g.id, "v": g.visit, "at": g.published, "label": g.date })).collect();
    let client = http_for(30)?;
    let url = format!("{base}/api/admin/c");
    let req = if slug.is_empty() { client.post(url).json(&serde_json::json!({ "name": name, "add": add })) } else { client.put(format!("{url}/{slug}")).json(&serde_json::json!({ "add": add })) };
    let s: Space = check(req.bearer_auth(cfg.token.trim()).send())?.json().map_err(|e| e.to_string())?;
    for (root, mut p, mut g) in list {
        // Changé d'espace : l'album quitte l'ancien, sinon deux clients le verraient.
        if !g.space.is_empty() && g.space != s.slug { drop_from(&client, &base, cfg, &g)?; }
        (g.space, g.space_url) = (s.slug.clone(), format!("{home}/{}", s.slug));
        p.album = Some(g);
        projects::save(&root, &p)?;
    }
    Ok(Space { name: name.into(), url: format!("{home}/{}", s.slug), ..s })
}

fn drop_from(client: &reqwest::blocking::Client, base: &str, cfg: &Cfg, g: &Gallery) -> Result<(), String> {
    let r = client.put(format!("{base}/api/admin/c/{}", g.space)).bearer_auth(cfg.token.trim()).json(&serde_json::json!({ "drop": [g.id] })).send();
    if matches!(&r, Ok(r) if r.status() == reqwest::StatusCode::NOT_FOUND) { return Ok(()); }
    check(r).map(|_| ())
}

/// Sort l'album de l'espace : la séance n'y compte plus ; le lien de l'album marche toujours.
pub fn space_drop(cfg: &Cfg, project: &str) -> Result<Gallery, String> {
    let (base, (root, mut p, mut g)) = (cfg.base()?, album_of(project)?);
    if !g.space.is_empty() { drop_from(&http_for(30)?, &base, cfg, &g)?; }
    (g.space, g.space_url) = (String::new(), String::new());
    p.album = Some(g.clone());
    projects::save(&root, &p)?;
    Ok(g)
}

pub fn usage(cfg: &Cfg) -> Result<Usage, String> {
    let base = cfg.base()?;
    check(http()?.get(format!("{base}/api/admin/usage")).bearer_auth(cfg.token.trim()).send())?.json().map_err(|e| e.to_string())
}

fn is_jpg(p: &Path) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))
}

/// Plus gros fichier accepté par la page en ligne (MAX_FULL dans cloud/worker.js).
const MAX_SENT: u64 = 95 * 1024 * 1024;

/// Grand côté des photos d'un album à solder, sans filigrane.
const LOCKED_EDGE: u32 = 1000;

/// Au-delà, il faut une page en ligne qui partage l'album en plusieurs archives (cloud/zip.js).
const ONE_ZIP: (usize, u64) = (900, 4_000_000_000);

/// Place que prendra une photo en ligne : un TIFF ou un RAW part en JPEG, bien plus léger que son fichier.
fn sent_size(p: &Path) -> u64 {
    let n = fs::metadata(p).map_or(0, |m| m.len());
    if is_jpg(p) { n.min(MAX_SENT) } else { n.min(30_000_000) }
}

/// Le JPEG livré : le fichier d'origine tel quel, sinon (TIFF, PSD, RAW, JPEG trop lourd pour la page) un JPEG en pleine définition.
fn original(p: &Path) -> Result<Vec<u8>, String> {
    if is_jpg(p) && fs::metadata(p).is_ok_and(|m| m.len() <= MAX_SENT) {
        let b = fs::read(p).map_err(|e| e.to_string())?;
        if b.starts_with(&[0xff, 0xd8, 0xff]) {
            return Ok(b);
        }
    }
    render_jpeg(p, None, 95, None).map(|r| r.0)
}

/// Album de livraison : un envoi = une fiche = un lien. La fiche est gardée dans l'application (`home`), rien
/// n'est écrit chez le photographe. `exports` : dossier des photos ; `album_of` : leur projet, s'il y en a un.
const FREE: &str = "album";

/// Fiche d'un nouvel envoi : un album déjà envoyé n'est jamais repris. Seul un envoi coupé en route, que
/// personne n'a vu, continue sur la même fiche pour ne pas tout renvoyer.
pub fn new_album(home: &Path, dir: &str, project: &str) -> Result<(String, projects::Project), String> {
    if !Path::new(dir).is_dir() {
        return Err("ce dossier est introuvable".into());
    }
    let cut = records(home).find(|(_, p)| p.exports == dir && p.album.as_ref().is_none_or(|g| g.url.is_empty()));
    let from = if project.is_empty() { None } else { projects::load(Path::new(project)) };
    let (at, id) = match cut {
        Some((at, p)) => (PathBuf::from(at), p),
        None => { let id = new_id()?; (home.join(&id), projects::Project { id, ..Default::default() }) }
    };
    let own = Path::new(dir).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let p = projects::Project {
        name: from.as_ref().map_or(own, |f| f.name.clone()),
        category: from.as_ref().map(|f| f.category.clone()).unwrap_or_default(),
        media: FREE.into(), exports: dir.into(), album_of: if from.is_some() { project.into() } else { String::new() }, created: projects::now(), ..id
    };
    fs::create_dir_all(&at).map_err(|e| e.to_string())?;
    projects::save(&at, &p)?;
    Ok((at.to_string_lossy().into_owned(), p))
}

fn records(home: &Path) -> impl Iterator<Item = (String, projects::Project)> {
    fs::read_dir(home).into_iter().flatten().flatten().filter_map(|e| Some((e.path().to_string_lossy().into_owned(), projects::load(&e.path())?)))
}

/// Albums en ligne, du plus récent au plus ancien.
pub fn free_albums(home: &Path) -> Vec<(String, projects::Project)> {
    let mut out: Vec<_> = records(home)
        .filter(|(_, p)| p.album.as_ref().is_some_and(|g| !g.url.is_empty()))
        .collect();
    out.sort_by_key(|(_, p)| std::cmp::Reverse(p.album.as_ref().map_or(0, |g| g.published)));
    out
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
struct Kept {
    size: u64,
    crc: i64,
}

/// Nom en ligne d'une photo : le sien (`name`), ou « -2 »… si une autre version y est déjà. Le client garde ainsi
/// l'ancienne, intacte, jusqu'à la fin de l'envoi. `names` : noms pris (en minuscules), dont `name`.
fn online_name(name: &str, k: Kept, have: &BTreeMap<String, Kept>, names: &Mutex<HashSet<String>>) -> String {
    if have.get(name) == Some(&k) {
        return name.into();
    }
    let stem = name.strip_suffix(".jpg").unwrap_or(name);
    let mut names = names.lock().unwrap();
    // Déjà envoyée sous un autre nom (essai coupé, album déjà modifié) : elle ne repart pas.
    let n = have.iter().find(|(n, x)| **x == k && n.starts_with(stem) && !names.contains(&n.to_lowercase())).map(|(n, _)| n.clone())
        .or_else(|| (!have.contains_key(name)).then(|| name.into()))
        .or_else(|| (2..).map(|i| format!("{stem}-{i}.jpg")).find(|n| !have.contains_key(n) && !names.contains(&n.to_lowercase())))
        .unwrap_or_default();
    names.insert(n.to_lowercase());
    n
}

/// Une vidéo part en morceaux de cette taille.
const PART: usize = 24 << 20;

/// Une adresse web lit partout le H.264 ; au-delà de ce débit, un téléphone attend.
fn reads_well(p: &Path, f: &Film) -> bool {
    let size = fs::metadata(p).map_or(0, |m| m.len());
    is_h264(p) && f.w.max(f.h) <= 1920 && size as f64 * 8.0 <= 14e6 * f.d.max(1.0)
}

/// Le codec est écrit dans la boîte « moov » du fichier MP4 ou MOV.
fn is_h264(p: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    let look = || -> std::io::Result<bool> {
        let mut f = fs::File::open(p)?;
        let (len, mut at) = (f.metadata()?.len(), 0u64);
        while at + 8 <= len {
            f.seek(SeekFrom::Start(at))?;
            let mut h = [0u8; 16];
            f.read_exact(&mut h[..8])?;
            let mut n = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as u64;
            if n == 1 {
                f.read_exact(&mut h[8..])?;
                n = u64::from_be_bytes(h[8..].try_into().unwrap());
            } else if n == 0 {
                n = len - at;
            }
            if n < 8 {
                return Ok(false);
            }
            if &h[4..8] == b"moov" {
                let mut b = Vec::new();
                f.seek(SeekFrom::Start(at))?;
                f.take(n.min(64 << 20)).read_to_end(&mut b)?;
                return Ok(b.windows(4).any(|w| w == b"avc1"));
            }
            at += n;
        }
        Ok(false)
    };
    look().unwrap_or(false)
}

/// Copie à regarder en ligne : 1080p, ou toute petite (`low`) pour un album à solder. Rend faux si cet ordinateur n'a pas
/// d'outil pour la faire : le Mac en a toujours un, Windows seulement avec ffmpeg.
fn lighter(src: &Path, out: &Path, low: bool) -> bool {
    use std::process::{Command, Stdio};
    let part = out.with_extension("en-cours.mp4");
    let _ = fs::remove_file(&part);
    let mut all: Vec<Command> = Vec::new();
    if let Some(ff) = crate::render::ffmpeg() {
        let (edge, crf, rate) = if low { (640, "28", "900k") } else { (1920, "21", "9M") };
        let mut c = Command::new(ff);
        c.args(["-v", "error", "-y", "-i"]).arg(src)
            .args(["-map", "0:v:0", "-map", "0:a:0?", "-vf", &format!("scale='if(gte(iw,ih),min({edge},iw),-2)':'if(gte(iw,ih),-2,min({edge},ih))'"), "-c:v", "libx264", "-preset", "veryfast", "-crf", crf, "-maxrate", rate, "-bufsize", "18M"])
            .args(["-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2", "-b:a", if low { "96k" } else { "160k" }, "-movflags", "+faststart"]).arg(&part);
        all.push(c);
    }
    if cfg!(target_os = "macos") {
        let mut c = Command::new("/usr/bin/avconvert");
        c.args(["--preset", if low { "Preset640x480" } else { "Preset1920x1080" }, "--replace", "--source"]).arg(src).arg("--output").arg(&part);
        all.push(c);
    }
    for mut c in all {
        c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        if c.status().is_ok_and(|s| s.success()) && is_h264(&part) && fs::rename(&part, out).is_ok() {
            return true;
        }
    }
    let _ = fs::remove_file(&part);
    false
}

/// Nom en ligne d'une vidéo : change dès que le fichier change.
fn film_id(p: &Path) -> Result<String, String> {
    let m = fs::metadata(p).map_err(|_| format!("« {} » est introuvable", p.display()))?;
    let at = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis());
    let mut n = 0xcbf2_9ce4_8422_2325u64;
    for b in format!("{}|{}|{at}", p.file_name().unwrap_or_default().to_string_lossy(), m.len()).bytes() {
        n = (n ^ b as u64).wrapping_mul(0x100_0000_01b3);
    }
    Ok(format!("{n:016x}"))
}

/// Envoie un gros fichier en morceaux. Ce qui est passé est noté dans `memo` : coupé, l'envoi reprend là, même le lendemain.
fn send_parts(client: &reqwest::blocking::Client, cfg: &Cfg, url: &str, src: &Path, memo: &Path, step: &dyn Fn(u64)) -> Result<(), String> {
    use std::io::{Read, Seek, SeekFrom};
    #[derive(Serialize, Deserialize, Default)]
    struct Memo {
        id: String,
        parts: Vec<String>,
    }
    let auth = |r: reqwest::blocking::RequestBuilder| r.bearer_auth(cfg.token.trim());
    let size = fs::metadata(src).map_err(|e| e.to_string())?.len();
    let mut m: Memo = fs::read(memo).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    for fresh in [false, true] {
        if fresh || m.id.is_empty() {
            let v: serde_json::Value = check(auth(client.post(url)).header("content-length", "0").send())?.json().map_err(|e| e.to_string())?;
            m = Memo { id: v["id"].as_str().ok_or("envoi de la vidéo refusé")?.into(), parts: vec![] };
        }
        let mut go = || -> Result<(), String> {
            let mut f = fs::File::open(src).map_err(|e| e.to_string())?;
            f.seek(SeekFrom::Start((m.parts.len() * PART) as u64)).map_err(|e| e.to_string())?;
            while ((m.parts.len() * PART) as u64) < size {
                step((m.parts.len() * PART) as u64);
                let mut b = Vec::with_capacity(PART);
                (&mut f).take(PART as u64).read_to_end(&mut b).map_err(|e| e.to_string())?;
                let mut tries = 0;
                let tag = loop {
                    let r = check(auth(client.put(format!("{url}?id={}&part={}", urlencode(&m.id), m.parts.len() + 1))).body(b.clone()).send()).and_then(|r| r.json::<serde_json::Value>().map_err(|e| e.to_string()));
                    match r {
                        Ok(v) => break v["etag"].as_str().unwrap_or_default().to_string(),
                        Err(e) if tries >= 4 || e.contains("410") => return Err(e),
                        Err(_) => { tries += 1; std::thread::sleep(Duration::from_secs(3 * tries)); }
                    }
                };
                m.parts.push(tag);
                let _ = fs::write(memo, serde_json::to_vec(&m).unwrap_or_default());
            }
            check(auth(client.post(format!("{url}?id={}", urlencode(&m.id)))).json(&serde_json::json!({ "parts": m.parts })).send()).map(|_| ())
        };
        match go() {
            Ok(()) => { let _ = fs::remove_file(memo); return Ok(()); }
            // Envoi trop vieux, oublié par le serveur : on le recommence une fois.
            Err(e) if e.contains("410") && !fresh => { let _ = fs::remove_file(memo); }
            Err(e) => return Err(e),
        }
    }
    Err("envoi de la vidéo impossible".into())
}

/// Met l'album de livraison en ligne. L'album n'est montré au client que complet : si une photo ne passe pas,
/// rien ne change pour lui, et un nouvel essai ne renvoie que ce qui manque.
pub fn publish_album(app: Option<&AppHandle>, cfg: &Cfg, req: AlbumReq) -> Result<Gallery, String> {
    let base = cfg.base()?;
    let root = PathBuf::from(&req.project);
    let mut proj = projects::load(&root).ok_or("projet introuvable (.planche.json)")?;
    let mut names = HashSet::new();
    let plan: Vec<(String, PathBuf)> = pairs(&req.files)
        .into_iter()
        .map(|(_, show)| {
            let stem = safe_name(&show.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default());
            let name = (1..).map(|i| if i == 1 { format!("{stem}.jpg") } else { format!("{stem}-{i}.jpg") }).find(|n| !names.contains(&n.to_lowercase())).unwrap_or_default();
            names.insert(name.to_lowercase());
            (name, show)
        })
        .collect();
    if plan.is_empty() && req.videos.is_empty() {
        return Err("aucune photo ni vidéo à livrer".into());
    }
    // (code en ligne, vidéo) ; la même vidéo choisie deux fois ne part qu'une fois.
    let mut films: Vec<(String, &Film)> = Vec::new();
    for f in &req.videos {
        let id = film_id(Path::new(&f.path))?;
        if !films.iter().any(|(x, _)| *x == id) {
            films.push((id, f));
        }
    }
    let client = http_for(1800)?; // une photo de 40 Mo sur une petite connexion prend plusieurs minutes
    let ping: serde_json::Value = check(client.get(format!("{base}/api/admin/ping")).bearer_auth(cfg.token.trim()).send())?.json().unwrap_or_default();
    if ping["album"].as_u64().unwrap_or(0) < 3 {
        return Err("la page en ligne du studio n'est pas encore à jour pour les albums".into());
    }
    // Une page plus ancienne ne connaît pas le nouveau dessin : le client voit alors l'album simple.
    let old = req.design.as_ref().filter(|d| !d.css.is_empty()); // dessiné avant le style : sa propre feuille de style
    if old.is_some() && ping["album"].as_u64().unwrap_or(0) < 4 {
        return Err("la page en ligne du studio n'est pas encore à jour pour les dessins de Claude : choisissez « Sans Claude » en attendant".into());
    }
    // Une page plus ancienne ne connaît pas le verrou : elle donnerait les photos.
    if req.locked && ping["album"].as_u64().unwrap_or(0) < 5 {
        return Err("la page en ligne du studio n'est pas encore à jour pour les albums à solder".into());
    }
    if !films.is_empty() && ping["album"].as_u64().unwrap_or(0) < 8 {
        return Err("la page en ligne du studio n'est pas encore à jour pour les vidéos".into());
    }
    let mut g = proj.album.clone().unwrap_or_default();
    if g.id.is_empty() {
        g.id = new_id()?;
        // Gardé tout de suite : si l'envoi est coupé, le suivant reprend au même endroit.
        proj.album = Some(g.clone());
        projects::save(&root, &proj)?;
    }
    #[derive(Deserialize, Default)]
    struct Have {
        files: BTreeMap<String, Kept>,
        #[serde(default)]
        locks: BTreeMap<String, Kept>,
        /// Vidéos : « film/… », « play/… », « low/… », « poster/… » et leur poids.
        #[serde(default)]
        films: BTreeMap<String, u64>,
    }
    let here = format!("{base}/api/admin/g/{}", g.id);
    let have: Have = check(client.get(format!("{here}/have")).bearer_auth(cfg.token.trim()).send())?.json().map_err(|e| e.to_string())?;
    // Jamais au-delà de ce que le studio a choisi (10 Go gratuits au départ).
    let weight: u64 = plan.iter().map(|(_, p)| sent_size(p)).sum();
    let heavy: u64 = films.iter().map(|(_, f)| fs::metadata(&f.path).map_or(0, |m| m.len()) + if reads_well(Path::new(&f.path), f) { 0 } else { (f.d * 1.2e6) as u64 }).sum();
    if (plan.len() > ONE_ZIP.0 || weight > ONE_ZIP.1) && ping["album"].as_u64().unwrap_or(0) < 6 {
        return Err("la page en ligne du studio n'est pas encore à jour pour un album aussi gros".into());
    }
    let u = usage(cfg)?;
    let mine: u64 = have.files.values().map(|k| k.size).sum::<u64>() + have.films.values().sum::<u64>();
    // Cloudflare compte en Go de 1000 Mo.
    let room = (u.free.min(10_000_000_000)).max(req.max_go.min(10_000) * 1_000_000_000);
    if u.used.saturating_sub(mine) + weight + heavy > room / 100 * 97 {
        return Err(format!("votre espace en ligne est plein ({:.1} Go sur {:.0}). Agrandissez-le dans Réglages → Sélection en ligne, ou supprimez d'anciens albums.", u.used as f64 / 1e9, room as f64 / 1e9));
    }

    let total = plan.len();
    let names = Mutex::new(names);
    let (next, done) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let photos = Mutex::new(vec![serde_json::Value::Null; total]);
    let failed = Mutex::new(Vec::<(String, String)>::new());
    let job = crate::files::job();
    let put = |url: String, crc: Option<u32>, body: Vec<u8>| {
        let mut last = Ok(());
        for _ in 0..2 {
            let mut r = client.put(&url).bearer_auth(cfg.token.trim()).header("content-type", "image/jpeg");
            if let Some(c) = crc {
                r = r.header("x-crc", c.to_string());
            }
            last = check(r.body(body.clone()).send()).map(|_| ());
            if last.is_ok() {
                break;
            }
        }
        last
    };
    std::thread::scope(|sc| {
        for _ in 0..2 {
            sc.spawn(|| loop {
                crate::files::set_job(&job);
                let i = next.fetch_add(1, Ordering::SeqCst);
                let Some((name, src)) = plan.get(i) else { break };
                let one = || -> Result<serde_json::Value, String> {
                    let big = original(src)?;
                    let (size, crc) = (big.len() as u64, crc32fast::hash(&big));
                    let (web, w, h) = render_jpeg(src, Some(2200), 84, None)?;
                    let kept = Kept { size, crc: crc as i64 };
                    let name = online_name(name, kept, &have.files, &names);
                    if have.files.get(&name) != Some(&kept) {
                        put(format!("{here}/img/{}", urlencode(&name)), None, web)?;
                        put(format!("{here}/full/{}", urlencode(&name)), Some(crc), big)?;
                    }
                    if req.locked {
                        // Sans filigrane, seule la petite taille protège : assez pour regarder, trop peu pour imprimer.
                        let (small, _, _) = render_jpeg(src, Some(if req.mark.is_some() { 1280 } else { LOCKED_EDGE }), 76, req.mark.as_ref())?;
                        let k = Kept { size: small.len() as u64, crc: crc32fast::hash(&small) as i64 };
                        if have.locks.get(&name) != Some(&k) {
                            put(format!("{here}/lock/{}", urlencode(&name)), Some(k.crc as u32), small)?;
                        }
                    }
                    Ok(serde_json::json!({ "n": name, "w": w, "h": h, "s": size, "c": crc }))
                };
                match one() {
                    Ok(v) => photos.lock().unwrap()[i] = v,
                    Err(e) => failed.lock().unwrap().push((name.clone(), e)),
                }
                let d = done.fetch_add(1, Ordering::SeqCst) + 1;
                if let Some(app) = app {
                    let _ = app.emit("copy-progress", Progress::new(d, total, name.clone()));
                }
            });
        }
    });
    let failed = failed.into_inner().unwrap();
    if let Some((n, e)) = failed.first() {
        return Err(format!("{} sur {total} envoyées. « {n} » : {e}. Réessayez : seules les photos manquantes repartiront.", total - failed.len()));
    }
    let photos = photos.into_inner().unwrap();
    let mut videos = Vec::new();
    for (i, (id, f)) in films.iter().enumerate() {
        let src = Path::new(&f.path);
        let ext = src.extension().map(|e| e.to_string_lossy().to_lowercase()).filter(|e| ["mp4", "m4v", "mov"].contains(&e.as_str()));
        let title = src.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let say = |what: &str, at: u64, of: u64| if let Some(app) = app {
            let _ = app.emit("copy-progress", Progress::new((at * 100 / of.max(1)) as usize, 100, format!("vidéo {} sur {} : {what} « {title} »", i + 1, films.len())));
        };
        let Some(ext) = ext else { return Err(format!("« {title} » n'est pas une vidéo MP4 ou MOV : exportez-la en MP4.")) };
        let there = |k: &str| have.films.contains_key(k);
        let put = |kind: &str, name: &str, file: &Path, what: &str| {
            let size = fs::metadata(file).map_or(0, |m| m.len());
            if size == 0 { return Err("fichier vide".into()); }
            send_parts(&client, cfg, &format!("{here}/{kind}/{name}"), file, &std::env::temp_dir().join(format!("studio8-{}-{kind}-{name}.json", g.id)), &|at| say(what, at, size))
        };
        let one = || -> Result<(), String> {
            let poster = format!("poster/{id}.jpg");
            if !there(&poster) {
                check(client.put(format!("{here}/{poster}")).bearer_auth(cfg.token.trim()).body(f.poster.clone()).send())?;
            }
            // La copie à regarder part d'abord : elle est petite. Sans elle, le client regarde l'original.
            for (kind, wanted) in [("play", !reads_well(src, f)), ("low", req.locked)] {
                let name = format!("{id}.mp4");
                if !wanted || there(&format!("{kind}/{name}")) { continue; }
                let tmp = std::env::temp_dir().join(format!("studio8-{kind}-{name}"));
                say("préparation de", 0, 1);
                if tmp.is_file() || lighter(src, &tmp, kind == "low") {
                    put(kind, &name, &tmp, "envoi de la copie à regarder de")?;
                    let _ = fs::remove_file(&tmp);
                }
            }
            let name = format!("{id}.{ext}");
            if there(&format!("film/{name}")) { Ok(()) } else { put("film", &name, src, "envoi de") }
        };
        one().map_err(|e| format!("« {title} » : {e}. Réessayez : l'envoi reprendra où il s'est arrêté."))?;
        videos.push(serde_json::json!({ "n": format!("{id}.{ext}"), "t": title, "w": f.w, "h": f.h, "d": f.d, "s": fs::metadata(src).map_or(0, |m| m.len()) }));
    }
    // Jusqu'à la fin du dernier jour : la date dite au client compte en entier.
    let until = if req.locked { 0 } else { last_moment(req.days) };
    let m = serde_json::json!({
        "kind": "album", "title": if proj.media == FREE { &req.client } else { &proj.name }, "client": req.client, "date": req.date, "studio": req.studio,
        "message": req.message, "thanks": req.thanks, "theme": req.theme, "design": old, "seed": req.design.as_ref().map(|d| &d.seed), "style": req.design.as_ref().filter(|_| old.is_none()).map(|d| &d.style), "photos": photos, "videos": videos, "until": until, "locked": req.locked, "signed": req.mark.is_some(), "due": req.due, "days": req.days, "wave": req.wave.trim(), "phone": req.phone.trim(), "pin": req.pin.trim(),
    });
    check(client.put(format!("{here}/manifest")).bearer_auth(cfg.token.trim()).json(&m).send())?;
    g.url = format!("{}/a/{}", shown(cfg).unwrap_or_else(|_| base.clone()), g.id);
    // Gardés pour la prochaine mise à jour de l'album.
    (g.theme, g.message, g.thanks, g.date) = (req.theme.clone(), req.message.clone(), req.thanks.clone(), req.date.clone());
    g.design = req.design.clone();
    g.published = projects::now();
    g.count = total as u32;
    let name = |v: &serde_json::Value| v["n"].as_str().unwrap_or_default().to_string();
    g.cover = photos.first().map(name).unwrap_or_default();
    g.files = photos.iter().zip(&plan).map(|(v, (_, p))| (name(v), rel(&root, p))).chain(videos.iter().zip(&films).map(|(v, (_, f))| (name(v), rel(&root, Path::new(&f.path))))).collect();
    g.videos = videos.len() as u32;
    (g.expires, g.until) = (0, until);
    (g.locked, g.days, g.due) = (req.locked, req.days, req.due);
    g.pin = req.pin.trim().to_string();
    proj = projects::load(&root).unwrap_or(proj);
    proj.album = Some(g.clone());
    if proj.media == FREE {
        proj.client = req.client;
    }
    projects::save(&root, &proj)?;
    Ok(g)
}

/// Fin du dernier jour de téléchargement (0 = sans limite).
fn last_moment(days: u32) -> u64 {
    const DAY: u64 = 86_400_000;
    if days > 0 { ((projects::now() / DAY) + days as u64 + 1) * DAY - 1 } else { 0 }
}

/// Le client a soldé : le même lien donne les photos en haute définition, sans filigrane. Rien n'est renvoyé.
pub fn album_unlock(cfg: &Cfg, project: &str) -> Result<Gallery, String> {
    let (base, (root, mut p, mut g)) = (cfg.base()?, album_of(project)?);
    let until = last_moment(g.days);
    check(http()?.put(format!("{base}/api/admin/g/{}/unlock", g.id)).bearer_auth(cfg.token.trim()).json(&serde_json::json!({ "until": until })).send())?;
    (g.locked, g.until) = (false, until);
    p.album = Some(g.clone());
    projects::save(&root, &p)?;
    Ok(g)
}

fn album_of(project: &str) -> Result<(PathBuf, projects::Project, Gallery), String> {
    let root = PathBuf::from(project);
    let p = projects::load(&root).ok_or("projet introuvable (.planche.json)")?;
    let g = p.album.clone().ok_or("ce projet n'a pas d'album en ligne")?;
    Ok((root, p, g))
}

/// Ouvert, téléchargé, payé. Un album que le paiement a ouvert tout seul est noté comme tel ici aussi.
pub fn album_state(cfg: &Cfg, project: &str) -> Result<Selection, String> {
    let (base, (root, _, g)) = (cfg.base()?, album_of(project)?);
    let s: Selection = check(http()?.get(format!("{base}/api/admin/g/{}/selection", g.id)).bearer_auth(cfg.token.trim()).send())?.json().map_err(|e| e.to_string())?;
    if g.locked && s.locked == Some(false) {
        if let Some(mut p) = projects::load(&root) {
            if let Some(a) = p.album.as_mut().filter(|a| a.id == g.id) {
                (a.locked, a.until) = (false, s.until);
                projects::save(&root, &p)?;
            }
        }
    }
    Ok(s)
}

/// Garde l'album (ou, avec `until`, son téléchargement) jusqu'à cette date (0 = pour toujours), sans renvoyer les photos.
pub fn album_keep(cfg: &Cfg, project: &str, date: u64, until: bool) -> Result<Gallery, String> {
    let what = if until { "until" } else { "expires" };
    let (base, (root, mut p, mut g)) = (cfg.base()?, album_of(project)?);
    check(http()?.put(format!("{base}/api/admin/g/{}/{what}", g.id)).bearer_auth(cfg.token.trim()).json(&serde_json::json!({ what: date })).send())?;
    if until { g.until = date } else { g.expires = date }
    p.album = Some(g.clone());
    projects::save(&root, &p)?;
    Ok(g)
}

pub fn album_remove(cfg: &Cfg, project: &str) -> Result<(), String> {
    let (base, (root, mut p, g)) = (cfg.base()?, album_of(project)?);
    check(http()?.delete(format!("{base}/api/admin/g/{}", g.id)).bearer_auth(cfg.token.trim()).send())?;
    p.album = None;
    projects::save(&root, &p)
}

/// La galerie n'existe plus sur le serveur (effacée par le ménage des galeries expirées).
fn gone(client: &reqwest::blocking::Client, base: &str, cfg: &Cfg, id: &str) -> Result<bool, String> {
    let r = client.get(format!("{base}/api/admin/g/{id}/selection")).bearer_auth(cfg.token.trim()).send();
    if matches!(&r, Ok(r) if r.status() == reqwest::StatusCode::NOT_FOUND) {
        return Ok(true);
    }
    check(r).map(|_| false)
}

/// Prise de vue RAW + JPEG : les deux fichiers d'une même photo (même nom, même dossier) ne font
/// qu'une photo en ligne. L'original gardé est le RAW ; l'image montrée est le JPEG de l'appareil.
fn pairs(files: &[String]) -> Vec<(PathBuf, PathBuf)> {
    let kind = |p: &Path| crate::scan::kind_of(&p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default());
    let mut order: Vec<(PathBuf, String)> = Vec::new();
    let mut groups: BTreeMap<(PathBuf, String), Vec<PathBuf>> = BTreeMap::new();
    for f in files {
        let p = PathBuf::from(f);
        let k = (p.parent().map(Path::to_path_buf).unwrap_or_default(), p.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default());
        let g = groups.entry(k.clone()).or_default();
        if g.is_empty() {
            order.push(k);
        }
        if !g.contains(&p) {
            g.push(p);
        }
    }
    order
        .into_iter()
        .map(|k| {
            let g = &groups[&k];
            let orig = g.iter().find(|p| kind(p) == Some("raw")).unwrap_or(&g[0]).clone();
            let show = g.iter().find(|p| kind(p) == Some("image")).unwrap_or(&orig).clone();
            (orig, show)
        })
        .collect()
}

/// Même contenu, octet par octet.
pub(crate) fn same_content(a: &Path, b: &Path) -> bool {
    use std::io::Read;
    let (Ok(ma), Ok(mb)) = (fs::metadata(a), fs::metadata(b)) else { return false };
    if ma.len() != mb.len() {
        return false;
    }
    let (Ok(mut fa), Ok(mut fb)) = (fs::File::open(a), fs::File::open(b)) else { return false };
    let (mut ba, mut bb) = (vec![0u8; 1 << 20], vec![0u8; 1 << 20]);
    loop {
        let n = match fa.read(&mut ba) {
            Ok(n) => n,
            Err(_) => return false,
        };
        if n == 0 {
            return true;
        }
        if fb.read_exact(&mut bb[..n]).is_err() || ba[..n] != bb[..n] {
            return false;
        }
    }
}

fn gallery_of(project: &str) -> Result<(PathBuf, projects::Project, Gallery), String> {
    let root = PathBuf::from(project);
    let p = projects::load(&root).ok_or("projet introuvable (.planche.json)")?;
    let g = p.gallery.clone().filter(|g| !g.id.is_empty()).ok_or("ce projet n'a pas de galerie en ligne")?;
    Ok((root, p, g))
}

pub fn selection(cfg: &Cfg, project: &str) -> Result<Selection, String> {
    let base = cfg.base()?;
    let (_, _, g) = gallery_of(project)?;
    let r = check(http()?.get(format!("{base}/api/admin/g/{}/selection", g.id)).bearer_auth(cfg.token.trim()).send())?;
    r.json::<Selection>().map_err(|e| e.to_string())
}

pub fn reopen(cfg: &Cfg, project: &str) -> Result<(), String> {
    let base = cfg.base()?;
    let (_, _, g) = gallery_of(project)?;
    check(http()?.post(format!("{base}/api/admin/g/{}/reopen", g.id)).bearer_auth(cfg.token.trim()).send()).map(|_| ())
}

pub fn remove(cfg: &Cfg, project: &str) -> Result<(), String> {
    let base = cfg.base()?;
    let (root, mut p, g) = gallery_of(project)?;
    check(http()?.delete(format!("{base}/api/admin/g/{}", g.id)).bearer_auth(cfg.token.trim()).send())?;
    p.gallery = None;
    p.gallery_try = None;
    projects::save(&root, &p)
}

/// Dossier des photos du shooting : 01_RAW (ou RAW, Brut, Originaux) sur les anciens projets,
/// sinon le dossier du projet lui-même (« Awa - 12 décembre », photos directement dedans).
pub fn source_dir(root: &Path) -> PathBuf {
    let raw = crate::shoots::subdirs(root).into_iter().find(|d| {
        let n = crate::shoots::fold(&d.file_name().unwrap_or_default().to_string_lossy());
        let core: String = n.chars().filter(char::is_ascii_alphabetic).collect();
        ["raw", "raws", "brut", "bruts", "original", "originals", "originaux"].contains(&core.as_str())
    });
    raw.unwrap_or_else(|| root.to_path_buf())
}

/// Photos à proposer au client : celles de `source_dir`, sans descendre dans les sous-dossiers
/// (02_SELECTION, CaptureOne… restent de côté).
pub fn source_photos(root: &Path) -> Vec<String> {
    let dir = source_dir(root);
    let mut v: Vec<String> = fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .map(|e| e.path())
        .filter(|p| {
            let n = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            !crate::scan::is_hidden(&n) && matches!(crate::scan::kind_of(&ext), Some("raw") | Some("image"))
        })
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

/// « SELECTION CLIENT AWA » : le client de la fiche, sinon le nom du projet, sinon celui du dossier.
/// Aucun nom sûr (photos dans « 12 décembre », à la racine d'un disque…) : 02_SELECTION.
fn selection_name(root: &Path) -> String {
    use crate::shoots::{classify, project_date, without_copy_number, Kind};
    let p = projects::load(root).unwrap_or_default();
    let bare = |n: &str| project_date(n).map(|(b, _, _)| b).unwrap_or_else(|| without_copy_number(n.trim()).to_string());
    let mut who = [p.client, p.name].iter().map(|n| bare(n)).find(|n| !n.trim().is_empty()).unwrap_or_default();
    if who.is_empty() {
        // « Awa/RAW » : la cliente est au-dessus du dossier de travail.
        let folder = root.ancestors().take(4).map(|d| d.file_name().unwrap_or_default().to_string_lossy().into_owned()).find(|n| classify(n) != Kind::Work).unwrap_or_default();
        if project_date(&folder).is_some() || classify(&folder) == Kind::Name {
            who = bare(&folder);
        }
    }
    let who: String = crate::files::sanitize(&who).chars().take(60).collect::<String>().to_uppercase();
    let name = format!("SELECTION CLIENT {}", who.trim().trim_end_matches('.'));
    if crate::shoots::is_named_selection(&name) { name } else { "02_SELECTION".into() }
}

/// Dossier « Sélection » du projet, au nom du client. Celui qui a déjà des photos garde son nom
/// (Capture One le connaît) ; un « 02_SELECTION » encore vide prend le nom du client.
pub fn selection_dir(root: &Path) -> PathBuf {
    let label = |d: &Path| d.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let named = |d: &Path| crate::shoots::is_named_selection(&label(d));
    let plain = |d: &Path| matches!(crate::drives::work_core(&label(d)).as_str(), "selection" | "selections");
    let mut found: Vec<PathBuf> = crate::shoots::subdirs(root).into_iter().filter(|d| is_selection(&label(d)) && !label(d).to_lowercase().starts_with("envoi")).collect();
    found.sort_by_key(|d| (!named(d), !plain(d), label(d)));
    let want = root.join(selection_name(root));
    match found.into_iter().next() {
        None => want,
        Some(d) if !named(&d) && plain(&d) && !want.exists() && !crate::diskorg::has_files(&d) && fs::rename(&d, &want).is_ok() => want,
        Some(d) => d,
    }
}

/// Une AUTRE prise porte-t-elle déjà ce nom, avec une autre extension (DSC_1.NEF du premier boîtier,
/// DSC_1.JPG du second) ? Leurs réglages se partageraient un seul DSC_1.xmp. Le RAW et le JPEG d'une
/// même photo, eux, vont ensemble.
fn other_shot(src: &Path, target: &Path) -> bool {
    let time = |p: &Path| crate::scan::ms(fs::metadata(p).and_then(|m| m.modified()));
    let (sc, st) = (crate::xmp::sidecar(src), crate::xmp::sidecar(target));
    let settings = sc.exists() && st.exists() && !same_content(&sc, &st);
    fs::read_dir(target.parent().unwrap_or(target)).into_iter().flatten().flatten().map(|e| e.path()).any(|p| {
        let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if p == target || p.file_stem() != target.file_stem() || crate::scan::kind_of(&ext).is_none() {
            return false;
        }
        let twin = p.extension().map(|x| src.with_extension(x)).unwrap_or_default();
        !same_content(&twin, &p) && (settings || time(&p).abs_diff(time(src)) > 10_000)
    })
}

/// Copie un original (et son .xmp) dans le dossier Sélection `dest`. Jamais d'écrasement : un fichier
/// du même nom mais différent (autre boîtier, autre séance) est gardé, et l'original choisi arrive à
/// côté sous un nom libre (« -1 »), pour lui et son .xmp. Faux : il y était déjà.
fn copy_to_selection(src: &Path, dest: &Path) -> Result<bool, String> {
    let fname = src.file_name().ok_or("nom de fichier invalide")?;
    let (stem, ext) = (src.file_stem().unwrap_or_default().to_string_lossy().into_owned(), src.extension().map(|e| e.to_string_lossy().into_owned()));
    let mut target = dest.join(fname);
    let mut i = 0;
    let mut found = false;
    while target.exists() || other_shot(src, &target) {
        if target.exists() && same_content(&target, src) {
            found = true;
            break;
        }
        i += 1;
        target = dest.join(match &ext { Some(e) => format!("{stem}-{i}.{e}"), None => format!("{stem}-{i}") });
    }
    if !found {
        crate::fsops::room(dest, fs::metadata(src).map(|m| m.len()).unwrap_or(0))?;
        fs::create_dir_all(dest).map_err(|e| e.to_string())?;
        crate::files::copy_verified(src, &target).map_err(|e| format!("{} : {e}", fname.to_string_lossy()))?;
    }
    // Le .xmp suit l'original, sans écraser celui (peut-être retouché) déjà dans Sélection.
    let sc = crate::xmp::sidecar(src);
    let st = crate::xmp::sidecar(&target);
    // Le développement fait dans Studio 8 aussi.
    for (sc, st) in [(sc, st), (crate::raw::sidecar(src), crate::raw::sidecar(&target))] {
        if sc.exists() && !st.exists() {
            let _ = fs::copy(&sc, &st);
        }
    }
    Ok(!found)
}

#[derive(Serialize, Debug, Default)]
pub struct SelectionReport {
    pub copied: usize,
    pub already: usize,
    pub dest: String,
    pub failed: Vec<String>,
}

/// Copie des photos (et leur .xmp) dans le dossier Sélection de leur projet, à ouvrir ensuite dans
/// Capture One. Chaque photo va dans la sélection de SON projet ; sans projet, dans un dossier
/// Sélection à côté d'elle. Une photo prise dans la sélection y est déjà.
pub fn add_to_selection(files: &[String]) -> Result<SelectionReport, String> {
    if files.is_empty() {
        return Err("choisissez d'abord des photos".into());
    }
    let mut r = SelectionReport::default();
    let mut touched = HashSet::new();
    for f in files {
        let src = Path::new(f);
        let name = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| f.clone());
        let Some(parent) = src.parent().filter(|_| src.is_file()) else {
            r.failed.push(format!("{name} : fichier introuvable"));
            continue;
        };
        // Une retouche n'est pas à retoucher : jamais de 02_SELECTION dans le dossier à part.
        if let Some(e) = crate::clients::exports_places(src).into_iter().find(|e| src.starts_with(e)) {
            r.failed.push(format!("{name} : déjà retouchée (dans {}). Choisissez plutôt la photo d'origine", e.file_name().unwrap_or_default().to_string_lossy()));
            continue;
        }
        let root = projects::find_root(src);
        // Déjà dans un dossier Sélection (celui du projet, ou plus bas dedans).
        let within = parent.ancestors().take_while(|a| Some(*a) != root.as_deref()).take(if root.is_some() { 8 } else { 1 })
            .find(|a| is_selection(&a.file_name().unwrap_or_default().to_string_lossy()));
        let dest = within.map(Path::to_path_buf).unwrap_or_else(|| selection_dir(root.as_deref().unwrap_or(parent)));
        if r.dest.is_empty() {
            r.dest = dest.to_string_lossy().into_owned();
        }
        if within.is_some() {
            r.already += 1;
            continue;
        }
        match copy_to_selection(src, &dest) {
            Ok(true) => {
                r.copied += 1;
                if let Some(p) = root.filter(|p| touched.insert(p.clone())) {
                    projects::touch(&p);
                }
            }
            Ok(false) => r.already += 1,
            Err(e) => r.failed.push(if e.contains(&name) { e } else { format!("{name} : {e}") }),
        }
    }
    Ok(r)
}

/// Copie les originaux choisis par le client (et leur fichier .xmp) dans le dossier Sélection.
pub fn apply(project: &str, picked: &[String]) -> Result<ApplyReport, String> {
    let (root, _, g) = gallery_of(project)?;
    let dest = selection_dir(&root);
    fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    let (mut copied, mut already, mut missing) = (0, 0, Vec::new());
    for n in picked {
        let Some(r) = g.files.get(n) else {
            missing.push(n.clone());
            continue;
        };
        // Le client a vu un JPEG : c'est le RAW de la même photo qui part à la retouche.
        let src = abs(&root, r);
        let src = raw_twin(&root, &src).unwrap_or(src);
        let Some(fname) = src.file_name() else { continue };
        if !src.exists() {
            missing.push(fname.to_string_lossy().into_owned());
            continue;
        }
        if copy_to_selection(&src, &dest)? { copied += 1 } else { already += 1 }
    }
    // Relu juste avant l'écriture, pour ne rien écraser.
    if let Some(mut p) = projects::load(&root) {
        if let Some(gg) = p.gallery.as_mut() {
            gg.applied_at = Some(projects::now());
            gg.applied_count = (copied + already) as u32;
            gg.picked = picked.to_vec();
        }
        p.last_activity = projects::now();
        projects::save(&root, &p)?;
    }
    Ok(ApplyReport { copied, already, missing, dest: dest.to_string_lossy().into_owned() })
}

/// Le RAW d'une photo proposée en JPEG : même nom, dans le même dossier, dans le dossier au-dessus,
/// ou dans celui des RAW du projet. Jamais une autre photo qui porterait le même numéro.
fn raw_twin(root: &Path, src: &Path) -> Option<PathBuf> {
    let kind = |p: &Path| crate::scan::kind_of(&p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default());
    if kind(src) == Some("raw") {
        return None;
    }
    let stem = src.file_stem()?.to_string_lossy().to_lowercase();
    let here = src.parent()?;
    let above = here.parent().filter(|p| p.starts_with(root));
    [Some(here.to_path_buf()), Some(source_dir(root)), above.map(Path::to_path_buf)].into_iter().flatten().find_map(|d| {
        fs::read_dir(d).ok()?.flatten().map(|e| e.path()).find(|p| {
            kind(p) == Some("raw")
                && !crate::scan::is_hidden(&p.file_name().unwrap_or_default().to_string_lossy())
                && p.file_stem().is_some_and(|s| s.to_string_lossy().to_lowercase() == stem)
                && match (crate::preview::capture_time(src), crate::preview::capture_time(p)) {
                    (Some(a), Some(b)) => a == b,
                    _ => true,
                }
        })
    })
}

/// Retient les photos choisies par le client sans rien copier (sélection déjà récupérée par une
/// ancienne version : une photo retirée exprès du dossier Sélection n'y revient pas).
pub fn mark(project: &str, picked: &[String]) -> Result<(), String> {
    let (root, mut p, mut g) = gallery_of(project)?;
    g.picked = picked.to_vec();
    p.gallery = Some(g);
    projects::save(&root, &p)
}

/// Retient les coups de cœur et les notes du client, pour les montrer sur les photos.
pub fn keep_notes(project: &str, notes: BTreeMap<String, Remark>) -> Result<(), String> {
    let (root, mut p, mut g) = gallery_of(project)?;
    if g.notes == notes {
        return Ok(());
    }
    g.notes = notes;
    p.gallery = Some(g);
    projects::save(&root, &p)
}

fn urlencode(s: &str) -> String {
    percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_long_and_varied() {
        let a = new_id().unwrap();
        let b = new_id().unwrap();
        assert_eq!(a.len(), 16);
        assert_ne!(a, b);
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    #[test]
    fn two_sendings_of_one_shoot_are_one_visit() {
        let t = std::env::temp_dir().join(format!("planche-visite-{}", new_id().unwrap()));
        let shoot = t.join("Awa - 3 décembre");
        fs::create_dir_all(&shoot).unwrap();
        projects::save(&shoot, &projects::Project { id: "seance".into(), ..Default::default() }).unwrap();
        let sent = |id: &str, of: &Path| projects::Project { id: id.into(), album_of: of.to_string_lossy().into_owned(), album: Some(Gallery::default()), ..Default::default() };
        assert_eq!(visit_of(&sent("a", &shoot)), visit_of(&sent("b", &shoot)));
        // Disque débranché : même dossier, même séance. Sans projet : chaque envoi est la sienne.
        assert_eq!(visit_of(&sent("a", &t.join("ailleurs"))), visit_of(&sent("b", &t.join("ailleurs"))));
        assert_ne!(visit_of(&sent("a", Path::new(""))), visit_of(&sent("b", Path::new(""))));
        // Déjà compté : la séance garde son nom, disque branché ou non.
        let mut p = sent("a", &shoot);
        p.album.as_mut().unwrap().visit = "avant".into();
        assert_eq!(visit_of(&p), "avant");
        fs::remove_dir_all(&t).unwrap();
    }

    #[test]
    fn the_selection_folder_has_the_client_name() {
        let t = std::env::temp_dir().join(format!("planche-selnom-{}", new_id().unwrap()));
        let dir = |p: &str| { let d = t.join(p); fs::create_dir_all(&d).unwrap(); d };
        let name = |d: &Path| selection_dir(d).file_name().unwrap().to_string_lossy().into_owned();
        let fiche = |d: &Path, client: &str, name: &str| projects::save(d, &projects::Project { id: "p".into(), client: client.into(), name: name.into(), ..Default::default() }).unwrap();
        // Le client de la fiche d'abord ; le 02_SELECTION vide de l'import prend son nom.
        let a = dir("Décembre/Awa - 12 décembre");
        fiche(&a, "Awa Koné", "Shooting studio");
        fs::create_dir_all(a.join("02_SELECTION")).unwrap();
        fs::write(a.join("02_SELECTION/.DS_Store"), b"x").unwrap();
        assert_eq!(name(&a), "SELECTION CLIENT AWA KONÉ");
        assert!(a.join("SELECTION CLIENT AWA KONÉ").is_dir() && !a.join("02_SELECTION").exists());
        assert_eq!(name(&a), "SELECTION CLIENT AWA KONÉ");
        // Ni recréé à l'import suivant, ni proposé au ménage, ni pris pour une cliente.
        assert!(crate::drives::work_dirs_to_create(&Default::default(), &a, false).is_empty());
        // Sans client : le nom du projet, sans sa date. Des petites images envoyées ne comptent pas.
        let b = dir("Décembre/Mariage Stella - 5 décembre");
        fiche(&b, "", "Mariage Stella - 5 décembre");
        fs::create_dir_all(b.join("ENVOI_SELECTION")).unwrap();
        assert_eq!(name(&b), "SELECTION CLIENT MARIAGE STELLA");
        // Déjà des photos dedans : le dossier garde son nom.
        let c = dir("Décembre/Koffi");
        fs::create_dir_all(c.join("02_SELECTION")).unwrap();
        fs::write(c.join("02_SELECTION/DSC_1.NEF"), b"x").unwrap();
        assert_eq!(name(&c), "02_SELECTION");
        // Pas de fiche : le nom du dossier, même depuis « RAW » ; un jour ou un mois n'est pas un client.
        assert_eq!(name(&dir("Décembre/Anya/RAW")), "SELECTION CLIENT ANYA");
        assert_eq!(name(&dir("Décembre/12 décembre")), "02_SELECTION");
        assert_eq!(name(&dir("Décembre")), "02_SELECTION");
        // Caractères interdits sous Windows.
        fiche(&dir("X"), "Awa / Koffi: duo.", "");
        assert_eq!(name(&t.join("X")), "SELECTION CLIENT AWA - KOFFI- DUO");
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn client_notes_are_kept_with_the_project() {
        let t = std::env::temp_dir().join(format!("planche-notes-{}", new_id().unwrap()));
        fs::create_dir_all(&t).unwrap();
        fs::write(t.join("DSC_1.NEF"), b"raw").unwrap();
        let mut g = Gallery { id: "abcdefghijkl".into(), ..Default::default() };
        g.files.insert("DSC_1.jpg".into(), "DSC_1.NEF".into());
        projects::save(&t, &projects::Project { id: "p".into(), name: "T".into(), gallery: Some(g), ..Default::default() }).unwrap();
        // Ce que le serveur renvoie ; un serveur d'avant les notes reste lisible.
        let s: Selection = serde_json::from_str(r#"{"picked":["DSC_1.jpg"],"rejected":[],"validated":true,"notes":{"DSC_1.jpg":{"love":true,"text":"Mon préféré"}}}"#).unwrap();
        assert!(serde_json::from_str::<Selection>(r#"{"picked":[],"validated":false}"#).unwrap().notes.is_empty());
        let path = t.to_str().unwrap();
        keep_notes(path, s.notes.clone()).unwrap();
        apply(path, &s.picked).unwrap();
        let g = projects::load(&t).unwrap().gallery.unwrap();
        assert_eq!((g.notes, g.picked.len()), (s.notes, 1));
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn a_jpeg_shown_to_the_client_brings_back_its_raw() {
        let t = std::env::temp_dir().join(format!("planche-online-{}", new_id().unwrap()));
        fs::create_dir_all(t.join("JPG")).unwrap();
        for f in ["DSC_1.NEF", "JPG/DSC_1.jpg", "JPG/DSC_2.JPG", "JPG/DSC_2.nef", "JPG/DSC_3.jpg"] {
            fs::write(t.join(f), f.as_bytes()).unwrap();
        }
        fs::write(t.join("JPG/._DSC_3.NEF"), b"double").unwrap();
        let mut g = Gallery { id: "abcdefghijkl".into(), ..Default::default() };
        for (n, f) in [("DSC_1.jpg", "JPG/DSC_1.jpg"), ("DSC_2.jpg", "JPG/DSC_2.JPG"), ("DSC_3.jpg", "JPG/DSC_3.jpg")] {
            g.files.insert(n.into(), f.into());
        }
        projects::save(&t, &projects::Project { id: "p".into(), name: "T".into(), gallery: Some(g), ..Default::default() }).unwrap();
        // Pas encore de dossier Sélection : il est créé.
        let r = apply(t.to_str().unwrap(), &["DSC_1.jpg".into(), "DSC_2.jpg".into(), "DSC_3.jpg".into()]).unwrap();
        assert_eq!((r.copied, r.missing.len()), (3, 0));
        let mut got: Vec<String> = fs::read_dir(&r.dest).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        got.sort();
        assert_eq!(got, ["DSC_1.NEF", "DSC_2.nef", "DSC_3.jpg"]);
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn apply_copies_picked_originals_into_selection() {
        let t = std::env::temp_dir().join(format!("planche-online-{}", new_id().unwrap()));
        let raw = t.join("01_RAW");
        fs::create_dir_all(&raw).unwrap();
        fs::create_dir_all(t.join("02_SELECTION")).unwrap();
        fs::write(raw.join("DSC_0001.NEF"), b"raw1").unwrap();
        fs::write(raw.join("DSC_0002.NEF"), b"raw2").unwrap();
        fs::write(raw.join("DSC_0002.xmp"), b"<x/>").unwrap();
        let mut g = Gallery { id: "abcdefghijkl".into(), ..Default::default() };
        g.files.insert("DSC_0001.jpg".into(), "01_RAW/DSC_0001.NEF".into());
        g.files.insert("DSC_0002.jpg".into(), "01_RAW/DSC_0002.NEF".into());
        let p = projects::Project { id: "p".into(), name: "Test".into(), gallery: Some(g), ..Default::default() };
        projects::save(&t, &p).unwrap();
        let r = apply(t.to_str().unwrap(), &["DSC_0002.jpg".into(), "inconnue.jpg".into()]).unwrap();
        assert_eq!((r.copied, r.already, r.missing.len()), (1, 0, 1));
        assert!(t.join("SELECTION CLIENT TEST/DSC_0002.NEF").exists());
        assert!(t.join("SELECTION CLIENT TEST/DSC_0002.xmp").exists());
        assert!(!t.join("SELECTION CLIENT TEST/DSC_0001.NEF").exists());
        let again = apply(t.to_str().unwrap(), &["DSC_0002.jpg".into()]).unwrap();
        assert_eq!((again.copied, again.already), (0, 1));
        let g = projects::load(&t).unwrap().gallery.unwrap();
        assert_eq!((g.applied_count, g.picked), (1, vec!["DSC_0002.jpg".to_string()]));
        // Seulement retenir : rien n'est copié.
        mark(t.to_str().unwrap(), &["DSC_0001.jpg".into()]).unwrap();
        let g = projects::load(&t).unwrap().gallery.unwrap();
        assert_eq!((g.applied_count, g.picked, g.files.len()), (1, vec!["DSC_0001.jpg".to_string()], 2));
        assert!(!t.join("SELECTION CLIENT TEST/DSC_0001.NEF").exists());
        let _ = fs::remove_dir_all(&t);
    }
}

#[cfg(test)]
mod more_tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let t = std::env::temp_dir().join(format!("planche-{tag}-{}", new_id().unwrap()));
        fs::create_dir_all(&t).unwrap();
        t
    }

    /// Une photo refaite sous le même nom n'écrase jamais celle que le client voit encore.
    #[test]
    fn a_redone_photo_gets_its_own_online_name() {
        let k = |crc| Kept { size: 10, crc };
        let mut have = BTreeMap::from([("DSC_12.jpg".to_string(), k(1))]);
        let name = |have: &BTreeMap<String, Kept>, crc| online_name("DSC_12.jpg", k(crc), have, &Mutex::new(HashSet::from(["dsc_12.jpg".into(), "dsc_12-2.jpg".into()])));
        assert_eq!(online_name("DSC_9.jpg", k(1), &have, &Mutex::default()), "DSC_9.jpg");
        assert_eq!(name(&have, 1), "DSC_12.jpg");
        assert_eq!(name(&have, 2), "DSC_12-3.jpg", "« DSC_12-2 » est une autre photo de l'album");
        // Envoi coupé puis repris, ou ancienne version effacée : la même photo garde le nom déjà envoyé.
        have.insert("DSC_12-3.jpg".into(), k(2));
        assert_eq!(name(&have, 2), "DSC_12-3.jpg");
        have.remove("DSC_12.jpg");
        assert_eq!(name(&have, 2), "DSC_12-3.jpg");
        assert_eq!(name(&have, 4), "DSC_12.jpg");
    }

    #[test]
    fn a_cut_upload_resumes_only_when_nothing_changed() {
        let day = 86_400_000;
        let t = Gallery { id: "a".into(), theme: "1200".into(), published: 10 * day, ..Default::default() };
        assert!(resumable(&t, "", "1200", 12 * day) && resumable(&t, "a", "1200", 12 * day));
        assert!(!resumable(&t, "b", "1200", 12 * day), "autre galerie");
        assert!(!resumable(&t, "", "1600", 12 * day), "autre taille ou autre filigrane");
        assert!(!resumable(&t, "", "1200", 16 * day), "le serveur va l'effacer");
    }

    #[test]
    fn raw_and_jpeg_of_one_shot_are_one_photo() {
        let f = |s: &str| s.to_string();
        let r = pairs(&[f("/a/DSC_1.JPG"), f("/a/DSC_1.NEF"), f("/a/DSC_2.jpg"), f("/b/DSC_1.jpg"), f("/a/DSC_3.CR3")]);
        let r: Vec<(String, String)> = r.iter().map(|(a, b)| (a.to_string_lossy().into(), b.to_string_lossy().into())).collect();
        assert_eq!(r, vec![
            (f("/a/DSC_1.NEF"), f("/a/DSC_1.JPG")),
            (f("/a/DSC_2.jpg"), f("/a/DSC_2.jpg")),
            (f("/b/DSC_1.jpg"), f("/b/DSC_1.jpg")),
            (f("/a/DSC_3.CR3"), f("/a/DSC_3.CR3")),
        ]);
    }

    #[test]
    fn apply_never_overwrites_and_stays_idempotent() {
        let t = tmp("ow");
        let (raw, sel) = (t.join("01_RAW"), t.join("02_SELECTION"));
        fs::create_dir_all(&raw).unwrap();
        fs::create_dir_all(&sel).unwrap();
        fs::write(raw.join("IMG_1.CR3"), b"client-choice").unwrap();
        fs::write(raw.join("IMG_1.xmp"), b"<new/>").unwrap();
        // Même nom, autre photo (même taille !) et .xmp retouché déjà dans Sélection.
        fs::write(sel.join("IMG_1.CR3"), b"other-photo!!").unwrap();
        fs::write(sel.join("IMG_1.xmp"), b"<edited/>").unwrap();
        let mut g = Gallery { id: "abcdefghijkl".into(), ..Default::default() };
        g.files.insert("IMG_1.jpg".into(), "01_RAW/IMG_1.CR3".into());
        projects::save(&t, &projects::Project { id: "p".into(), name: "T".into(), gallery: Some(g), ..Default::default() }).unwrap();
        let r = apply(t.to_str().unwrap(), &["IMG_1.jpg".into()]).unwrap();
        assert_eq!((r.copied, r.already), (1, 0));
        assert_eq!(fs::read(sel.join("IMG_1.CR3")).unwrap(), b"other-photo!!");
        assert_eq!(fs::read(sel.join("IMG_1.xmp")).unwrap(), b"<edited/>");
        assert_eq!(fs::read(sel.join("IMG_1-1.CR3")).unwrap(), b"client-choice");
        assert_eq!(fs::read(sel.join("IMG_1-1.xmp")).unwrap(), b"<new/>");
        let again = apply(t.to_str().unwrap(), &["IMG_1.jpg".into()]).unwrap();
        assert_eq!((again.copied, again.already), (0, 1));
        assert!(!sel.join("IMG_1-2.CR3").exists());
        let _ = fs::remove_dir_all(&t);
    }
    /// Rangement par client et date : photos directement dans « Awa - 12 décembre », la sélection
    /// du client est copiée dans le 02_SELECTION déjà créé.
    #[test]
    fn client_date_folder_offers_root_photos_and_copies_into_selection() {
        let t = tmp("jour").join("Awa - 12 décembre");
        let (sel, liv) = (t.join("02_SELECTION"), t.join("04_LIVRAISON"));
        fs::create_dir_all(&sel).unwrap();
        fs::create_dir_all(&liv).unwrap();
        fs::write(t.join("DSC_1.NEF"), b"raw1").unwrap();
        fs::write(t.join("DSC_1.JPG"), b"jpg1").unwrap();
        fs::write(t.join("DSC_2.NEF"), b"raw2").unwrap();
        fs::write(t.join("DSC_2.xmp"), b"<x/>").unwrap();
        fs::write(t.join("._DSC_2.NEF"), b"mac").unwrap();
        fs::write(t.join("notes.txt"), b"x").unwrap();
        fs::write(liv.join("DSC_9.jpg"), b"retouchee").unwrap();
        fs::write(sel.join("DSC_8.NEF"), b"ancienne").unwrap();
        assert_eq!(source_dir(&t), t);
        let names: Vec<String> = source_photos(&t).iter().map(|p| Path::new(p).file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["DSC_1.JPG", "DSC_1.NEF", "DSC_2.NEF"]);
        // RAW + JPEG : une photo, original = RAW, chemin relatif au projet.
        let pr = pairs(&source_photos(&t));
        assert_eq!(pr.len(), 2);
        let mut g = Gallery { id: "abcdefghijkl".into(), ..Default::default() };
        for (orig, _) in &pr {
            let stem = orig.file_stem().unwrap().to_string_lossy().into_owned();
            g.files.insert(format!("{stem}.jpg"), rel(&t, orig));
        }
        assert_eq!(g.files["DSC_1.jpg"], "DSC_1.NEF");
        projects::save(&t, &projects::Project { id: "p".into(), name: "Awa".into(), gallery: Some(g), ..Default::default() }).unwrap();
        let r = apply(t.to_str().unwrap(), &["DSC_2.jpg".into()]).unwrap();
        assert_eq!((r.copied, r.missing.len()), (1, 0));
        assert_eq!(PathBuf::from(&r.dest), sel);
        assert_eq!(fs::read(sel.join("DSC_2.NEF")).unwrap(), b"raw2");
        assert!(sel.join("DSC_2.xmp").exists());
        // Copie, pas déplacement : l'original reste dans le projet.
        assert!(t.join("DSC_2.NEF").exists());
        assert!(!t.join("Sélection").exists() && sel.join("DSC_8.NEF").exists());
        // Ancien projet : les photos du 01_RAW.
        let old = tmp("ancien");
        fs::create_dir_all(old.join("01_RAW")).unwrap();
        fs::write(old.join("01_RAW/IMG_1.CR3"), b"x").unwrap();
        assert_eq!(source_dir(&old), old.join("01_RAW"));
        assert_eq!(source_photos(&old).len(), 1);
        let _ = fs::remove_dir_all(t.parent().unwrap());
        let _ = fs::remove_dir_all(&old);
    }
}

#[cfg(test)]
mod live {
    use super::*;

    fn cfg() -> Cfg {
        Cfg { url: std::env::var("PLANCHE_TEST_URL").unwrap(), token: std::env::var("PLANCHE_TEST_TOKEN").unwrap() }
    }

    fn shoot(dir: &Path, n: usize) -> Vec<String> {
        fs::create_dir_all(dir).unwrap();
        (0..n)
            .map(|i| {
                let p = dir.join(format!("IMG_{i}.jpg"));
                let c = [(40 * i % 255) as u8, (90 + 17 * i % 160) as u8, 160];
                image::RgbImage::from_fn(3000, 2000, |x, y| image::Rgb([c[0].wrapping_add((x / 12) as u8), c[1], c[2].wrapping_add((y / 9) as u8)])).save(&p).unwrap();
                p.to_string_lossy().into_owned()
            })
            .collect()
    }

    fn req(t: &Path, files: Vec<String>, pin: Option<&str>) -> PublishReq {
        let wm = Watermark { text: "© Studio 8".into(), logo: None, font: None, color: None, position: "center".into(), opacity: 0.4, scale: 0.45 };
        PublishReq { project: t.to_string_lossy().into_owned(), files, title: "Mariage Awa & Koffi".into(), studio: "Studio 8".into(), message: "Bonjour Awa, voici vos photos.".into(), target: 3, pin: pin.map(String::from), max_edge: 1200, quality: 55, watermark: Some(wm), expires_days: 30 }
    }

    /// Contre un serveur lancé avec « wrangler dev » : PLANCHE_TEST_URL=http://127.0.0.1:8787 PLANCHE_TEST_TOKEN=…
    #[test]
    #[ignore]
    fn publish_select_apply_remove() {
        let cfg = cfg();
        ping(&cfg).unwrap();
        assert!(ping(&Cfg { token: "faux".into(), ..cfg.clone() }).unwrap_err().contains("refusée"));
        let t = std::env::temp_dir().join(format!("planche-live-{}", new_id().unwrap()));
        let raw = t.join("01_RAW");
        let mut files = shoot(&raw, 3);
        // Prise RAW + JPEG : IMG_2.NEF va avec IMG_2.jpg (une seule photo en ligne, original = RAW).
        fs::write(raw.join("IMG_2.NEF"), b"raw-bytes").unwrap();
        fs::write(raw.join("IMG_2.xmp"), b"<x/>").unwrap();
        files.push(raw.join("IMG_2.NEF").to_string_lossy().into_owned());
        projects::save(&t, &projects::Project { id: "p".into(), name: "Live".into(), ..Default::default() }).unwrap();
        let r = publish(None, &cfg, req(&t, files.clone(), Some("2468"))).unwrap();
        assert_eq!((r.uploaded, r.failed.len(), r.gallery.count), (3, 0, 3));
        assert_eq!(r.gallery.files["IMG_2.jpg"], "01_RAW/IMG_2.NEF");
        let id = r.gallery.id.clone();
        // Republier ne renvoie pas les photos déjà en ligne, et garde le code.
        let r2 = publish(None, &cfg, req(&t, files.clone(), None)).unwrap();
        assert_eq!((r2.uploaded, r2.gallery.id.clone(), r2.gallery.pin.clone()), (0, id.clone(), "2468".to_string()));

        // Envoi coupé avant la fin (la fiche ne connaît que l'essai) : même galerie, rien ne repart. Un autre
        // filigrane : tout repart ailleurs, jamais une ancienne photo sans filigrane.
        let cut = |look: String| { let mut p = projects::load(&t).unwrap(); let g = p.gallery.take().unwrap();
            p.gallery_try = Some(Gallery { id: g.id, files: g.files, published: projects::now(), theme: look, ..Default::default() }); projects::save(&t, &p).unwrap(); };
        let rq = req(&t, files.clone(), Some("2468"));
        cut(format!("{} false 1200 55 {:?}", cfg.base().unwrap(), rq.watermark));
        let r3 = publish(None, &cfg, rq).unwrap();
        assert_eq!((r3.uploaded, r3.gallery.id.as_str(), r3.gallery.count), (0, id.as_str(), 3));
        let p = projects::load(&t).unwrap();
        assert!(p.gallery_try.is_none() && p.deliver_count == Some(3));
        cut(format!("{} false 1200 55 None", cfg.base().unwrap()));
        let r4 = publish(None, &cfg, PublishReq { target: 0, ..req(&t, files.clone(), Some("2468")) }).unwrap();
        assert!(r4.uploaded == 3 && r4.gallery.id != id && projects::load(&t).unwrap().deliver_count.is_none());
        remove(&cfg, t.to_str().unwrap()).unwrap();
        let mut p = projects::load(&t).unwrap();
        p.gallery = Some(r3.gallery);
        projects::save(&t, &p).unwrap();

        // Le client : sans code, refusé ; avec le code, il voit la galerie et l'image avec filigrane.
        let c = http().unwrap();
        let api = format!("{}/api/g/{id}", cfg.url);
        assert_eq!(c.get(&api).send().unwrap().status(), 401);
        assert_eq!(c.get(format!("{}/img/{id}/IMG_0.jpg", cfg.url)).send().unwrap().status(), 404);
        // « Voir comme le client » ne compte pas comme une ouverture.
        assert_eq!(c.get(format!("{api}?apercu")).header("x-pin", "2468").send().unwrap().status(), 200);
        assert_eq!(selection(&cfg, t.to_str().unwrap()).unwrap().opened, 0);
        let g: serde_json::Value = c.get(&api).header("x-pin", "2468").send().unwrap().json().unwrap();
        assert_eq!(g["photos"].as_array().unwrap().len(), 3);
        assert_eq!((g["target"].as_u64(), g["title"].as_str()), (Some(3), Some("Mariage Awa & Koffi")));
        let img = c.get(format!("{}/img/{id}/IMG_0.jpg?p=2468", cfg.url)).send().unwrap();
        assert_eq!(img.status(), 200);
        let im = image::load_from_memory(&img.bytes().unwrap()).unwrap();
        assert_eq!((im.width(), im.height()), (1200, 800));
        assert!(selection(&cfg, t.to_str().unwrap()).unwrap().opened > 0);
        // Le client ne peut pas lire les routes d'administration.
        assert_eq!(c.get(format!("{}/api/admin/g/{id}/selection", cfg.url)).header("x-pin", "2468").send().unwrap().status(), 401);
        // Choix en cours (avec un nom inconnu, ignoré), puis validation.
        let post = |b: serde_json::Value| c.post(format!("{api}/selection")).header("x-pin", "2468").json(&b).send().unwrap();
        assert!(post(serde_json::json!({"picked": ["IMG_0.jpg", "../x.jpg"]})).status().is_success());
        let s = selection(&cfg, t.to_str().unwrap()).unwrap();
        assert_eq!((s.picked.clone(), s.validated), (vec!["IMG_0.jpg".to_string()], false));
        // Deux téléphones, même lien : chacun n'enregistre que les photos qu'il a touchées, même en même temps.
        assert!(post(serde_json::json!({"only": ["IMG_1.jpg"], "picked": ["IMG_1.jpg"], "rejected": [], "notes": {"IMG_1.jpg": {"love": true, "text": "Awa"}}})).status().is_success());
        std::thread::scope(|sc| {
            sc.spawn(|| assert!(post(serde_json::json!({"only": ["IMG_2.jpg"], "picked": ["IMG_2.jpg"], "rejected": [], "notes": {}})).status().is_success()));
            sc.spawn(|| assert!(post(serde_json::json!({"only": ["IMG_0.jpg"], "picked": [], "rejected": ["IMG_0.jpg"], "notes": {}})).status().is_success()));
        });
        let s = selection(&cfg, t.to_str().unwrap()).unwrap();
        assert_eq!((s.picked.iter().map(String::as_str).collect::<HashSet<_>>(), s.notes["IMG_1.jpg"].text.as_str()), (HashSet::from(["IMG_1.jpg", "IMG_2.jpg"]), "Awa"));
        assert!(post(serde_json::json!({"picked": ["IMG_1.jpg", "IMG_2.jpg"], "validate": true, "comment": "Merci !"})).status().is_success());
        assert_eq!(post(serde_json::json!({"picked": []})).status(), 409);
        let s = selection(&cfg, t.to_str().unwrap()).unwrap();
        assert!(s.validated && s.validated_at.is_some());
        assert_eq!(s.comment, "Merci !");

        let sel = t.join("SELECTION CLIENT LIVE");
        let a = apply(t.to_str().unwrap(), &s.picked).unwrap();
        assert_eq!((a.copied, a.already, a.missing.len()), (2, 0, 0));
        assert!(sel.join("IMG_1.jpg").exists() && sel.join("IMG_2.NEF").exists() && sel.join("IMG_2.xmp").exists());
        assert!(!sel.join("IMG_2.jpg").exists());
        let a = apply(t.to_str().unwrap(), &s.picked).unwrap();
        assert_eq!((a.copied, a.already), (0, 2));

        reopen(&cfg, t.to_str().unwrap()).unwrap();
        assert!(!selection(&cfg, t.to_str().unwrap()).unwrap().validated);
        assert!(post(serde_json::json!({"picked": ["IMG_1.jpg"]})).status().is_success());

        // Galerie effacée en ligne (ménage des galeries expirées) : republier renvoie tout.
        check(c.delete(format!("{}/api/admin/g/{id}", cfg.url)).bearer_auth(&cfg.token).send()).unwrap();
        assert!(selection(&cfg, t.to_str().unwrap()).unwrap_err().contains("n'existe plus"));
        let r3 = publish(None, &cfg, req(&t, files, Some(""))).unwrap();
        assert_eq!((r3.uploaded, r3.gallery.id.clone()), (3, id.clone()));
        assert_eq!(c.get(format!("{}/img/{id}/IMG_0.jpg", cfg.url)).send().unwrap().status(), 200);

        remove(&cfg, t.to_str().unwrap()).unwrap();
        assert!(projects::load(&t).unwrap().gallery.is_none());
        assert_eq!(c.get(&api).send().unwrap().status(), 404);
        let _ = fs::remove_dir_all(&t);
    }

    /// Album à solder : le client voit des photos réduites (signées ou non), rien d'autre ne sort ; une fois débloqué, le même lien donne tout.
    #[test]
    #[ignore]
    fn album_locked_until_paid() {
        let cfg = cfg();
        let t = std::env::temp_dir().join(format!("planche-solde-{}", new_id().unwrap()));
        let dir = t.join("Awa");
        fs::create_dir_all(&dir).unwrap();
        let files: Vec<String> = (0..3).map(|i| { let p = dir.join(format!("IMG_{i}.jpg")); image::RgbImage::from_pixel(2600, 1700, image::Rgb([40 + i * 30, 90, 60])).save(&p).unwrap(); p.to_string_lossy().into_owned() }).collect();
        projects::save(&t, &projects::Project { id: "p".into(), name: "Live".into(), ..Default::default() }).unwrap();
        let path = t.to_string_lossy().into_owned();
        let wm = crate::export::Watermark { text: "© Studio 8".into(), logo: None, font: None, color: None, position: "tile".into(), opacity: 0.5, scale: 0.3 };
        let make = |locked: bool, mark: bool| AlbumReq { project: path.clone(), files: files.clone(), client: "Awa".into(), date: String::new(), studio: "Studio 8".into(), design: None, locked, mark: mark.then(|| wm.clone()), due: 25_000, wave: "https://pay.wave.com/m/M_ci_essai/c/ci/".into(), phone: "07 00 00 00 00".into(), message: String::new(), thanks: String::new(), pin: String::new(), days: 14, max_go: 0, theme: String::new(), videos: vec![] };
        let req = |locked: bool| make(locked, locked);
        let c = http().unwrap();
        let get = |u: String| c.get(format!("{}{u}", cfg.url)).send().unwrap();
        let g = publish_album(None, &cfg, req(true)).unwrap();
        assert!(g.locked && g.until == 0 && g.days == 14);
        let (img, full, zip, api) = (format!("/img/{}/IMG_1.jpg", g.id), format!("/full/{}/IMG_1.jpg", g.id), format!("/zip/{}/a.zip", g.id), format!("/api/g/{}", g.id));
        let shut = || {
            for u in [&full, &zip, &format!("{full}?apercu"), &format!("/lock/{}/IMG_1.jpg", g.id)] {
                let r = get(u.clone());
                assert!(r.status() == 404 || !r.headers()["content-type"].to_str().unwrap().contains("image"), "{u}");
            }
            let i = image::load_from_memory(&get(img.clone()).bytes().unwrap()).unwrap().to_rgb8();
            assert_eq!(i.width(), 1280);
            assert!(i.pixels().filter(|p| p.0[0] > 110).count() > 5000, "le filigrane est dans l'image");
            let a: serde_json::Value = get(api.clone()).json().unwrap();
            assert_eq!((a["locked"].as_bool(), a["hd"].as_bool(), a["until"].as_u64()), (Some(true), Some(false), Some(0)));
        };
        shut();
        // Trois mois sans payer : la haute définition est toujours là, prête pour le jour du solde.
        check(c.get(format!("{}/cdn-cgi/handler/scheduled?time={}", cfg.url, projects::now() + 90 * 86_400_000)).send()).unwrap();
        // Une application plus ancienne qui ne connaît pas le verrou ne l'ouvre pas.
        let old = serde_json::json!({ "kind": "album", "title": "Awa", "photos": [{ "n": "IMG_1.jpg", "w": 3, "h": 2 }], "until": 0 });
        check(c.put(format!("{}/api/admin/g/{}/manifest", cfg.url, g.id)).bearer_auth(&cfg.token).json(&old).send()).unwrap();
        shut();
        publish_album(None, &cfg, req(true)).unwrap();
        shut();
        // Sans la clé du studio, personne ne débloque.
        assert_eq!(c.put(format!("{}/api/admin/g/{}/unlock", cfg.url, g.id)).json(&serde_json::json!({ "until": 0 })).send().unwrap().status(), 401);
        let paid = album_unlock(&cfg, &path).unwrap();
        assert!(!paid.locked && paid.until > projects::now() + 14 * 86_400_000 && paid.url == g.url);
        assert!(!projects::load(&t).unwrap().album.unwrap().locked);
        assert_eq!(get(full.clone()).bytes().unwrap(), fs::read(&files[1]).unwrap());
        assert_eq!(get(zip.clone()).status(), 200);
        assert_eq!(image::load_from_memory(&get(img.clone()).bytes().unwrap()).unwrap().width(), 2200);
        // Reverrouillé sans filigrane : petite photo propre, toujours rien à télécharger.
        publish_album(None, &cfg, make(true, false)).unwrap();
        let i = image::load_from_memory(&get(img.clone()).bytes().unwrap()).unwrap().to_rgb8();
        assert!(i.width() == LOCKED_EDGE && i.pixels().all(|p| p.0[0] < 110));
        assert!(get(full.clone()).status() == 404 && get(zip.clone()).status() == 404);
        // Reverrouillé avec filigrane, puis rouvert par « Modifier cet album ».
        publish_album(None, &cfg, req(true)).unwrap();
        shut();
        publish_album(None, &cfg, req(false)).unwrap();
        assert_eq!(get(full.clone()).status(), 200);
        album_remove(&cfg, &path).unwrap();
        assert_eq!(get(img.clone()).status(), 404);
        let _ = fs::remove_dir_all(&t);
    }

    /// Album de livraison : les fichiers d'origine arrivent intacts, seuls ou en archive ZIP.
    #[test]
    #[ignore]
    fn album_delivers_the_untouched_originals() {
        let cfg = cfg();
        let t = std::env::temp_dir().join(format!("planche-album-{}", new_id().unwrap()));
        fs::create_dir_all(&t).unwrap();
        let real = std::env::var("PLANCHE_TEST_PHOTOS").ok();
        let mut files = match &real {
            Some(d) => { let mut v: Vec<String> = fs::read_dir(d).unwrap().flatten().map(|e| e.path().to_string_lossy().into_owned()).collect(); v.sort(); v }
            None => shoot(&t.join("Awa Koné été"), 4),
        };
        projects::save(&t, &projects::Project { id: "p".into(), name: "Live".into(), ..Default::default() }).unwrap();
        let path = t.to_string_lossy().into_owned();
        let req = |files: &[String], pin: &str| AlbumReq { project: path.clone(), files: files.to_vec(), client: "Awa".into(), date: "12 décembre 2026".into(), studio: "Studio 8".into(), design: None, locked: false, mark: None, due: 0, wave: String::new(), phone: String::new(), message: "Une séance tout en douceur, entre lumière du matin et rires de fin d'après-midi.".into(), thanks: "Merci pour votre confiance.\nCes images sont à vous : gardez-les, imprimez-les, partagez-les.".into(), pin: pin.into(), days: 14, max_go: 0, theme: "noel".into(), videos: vec![] };
        let g = publish_album(None, &cfg, req(&files, "2468")).unwrap();
        assert_eq!((g.count as usize, g.files.len()), (files.len(), files.len()));
        let c = http().unwrap();
        let name = Path::new(&files[1]).file_stem().unwrap().to_string_lossy().into_owned() + ".jpg";
        let get = |u: String| c.get(format!("{}{u}", cfg.url)).send().unwrap();
        assert_eq!(get(format!("/full/{}/{}", g.id, urlencode(&name))).status(), 404); // sans code
        let r = get(format!("/full/{}/{}?p=2468", g.id, urlencode(&name)));
        assert!(r.headers()["content-disposition"].to_str().unwrap().starts_with("attachment"));
        assert_eq!(r.bytes().unwrap(), fs::read(&files[1]).unwrap());
        // Une seule photo prise : ce n'est pas encore « téléchargé ». Une photo coupée reprend où elle s'était arrêtée.
        let wait = |done: &dyn Fn(&Selection) -> bool| (0..30).any(|_| done(&album_state(&cfg, &path).unwrap()) || { std::thread::sleep(Duration::from_millis(100)); false });
        assert!(wait(&|s| s.got == [name.clone()] && s.downloaded.is_none()));
        let part = |range: &str, tag: &str| c.get(format!("{}/full/{}/{}?p=2468", cfg.url, g.id, urlencode(&name))).header("range", range).header("if-range", tag).send().unwrap();
        let whole = fs::read(&files[1]).unwrap();
        let tag = get(format!("/full/{}/{}?p=2468", g.id, urlencode(&name))).headers()["etag"].to_str().unwrap().to_string();
        let r = part("bytes=1000-", &tag);
        assert_eq!((r.status().as_u16(), r.headers()["content-range"].to_str().unwrap()), (206, format!("bytes 1000-{}/{}", whole.len() - 1, whole.len()).as_str()));
        assert_eq!(r.bytes().unwrap(), whole[1000..]);
        assert_eq!(part("bytes=10-19", &tag).bytes().unwrap(), whole[10..20]);
        assert_eq!(part("bytes=1000-", "\"autre\"").status(), 200, "fichier changé : tout repart");
        assert_eq!(part("bytes=999999999-", &tag).status(), 416);
        let r = get(format!("/zip/{}/{}?p=2468", g.id, urlencode("Photos Awa Koné.zip")));
        let len: usize = r.headers()["content-length"].to_str().unwrap().parse().unwrap();
        let z = r.bytes().unwrap();
        assert_eq!(z.len(), len);
        if let Ok(out) = std::env::var("PLANCHE_TEST_OUT") {
            fs::write(format!("{out}.zip"), &z).unwrap();
        }
        assert!(wait(&|s| s.downloaded.is_some() && s.got.len() == files.len()));
        // Photo refaite sous le même nom, envoi pas encore fini : le client garde l'ancienne, « Tout télécharger » marche.
        let old = fs::read(&files[0]).unwrap();
        let first = Path::new(&files[0]).file_stem().unwrap().to_string_lossy().into_owned();
        if real.is_none() {
            image::RgbImage::from_pixel(900, 600, image::Rgb([9, 90, 9])).save(&files[0]).unwrap();
            let bad = t.join("Awa Koné été/illisible.jpg");
            fs::write(&bad, b"rien").unwrap();
            let mut more = files.clone();
            more.push(bad.to_string_lossy().into_owned());
            assert!(publish_album(None, &cfg, req(&more, "2468")).is_err());
            assert_eq!(get(format!("/full/{}/{}?p=2468", g.id, urlencode(&format!("{first}.jpg")))).bytes().unwrap(), old);
            assert_eq!(get(format!("/zip/{}/a.zip?p=2468", g.id)).bytes().unwrap().len(), len);
            let g3 = publish_album(None, &cfg, req(&files, "2468")).unwrap();
            assert_eq!((g3.cover.as_str(), g3.files.len()), (format!("{first}-2.jpg").as_str(), files.len()));
            assert_eq!(get(format!("/full/{}/{}?p=2468", g.id, urlencode(&g3.cover))).bytes().unwrap(), fs::read(&files[0]).unwrap());
            assert_eq!(get(format!("/full/{}/{}?p=2468", g.id, urlencode(&format!("{first}.jpg")))).status(), 404);
            assert_eq!(publish_album(None, &cfg, req(&files, "2468")).unwrap().cover, g3.cover, "inchangée : même nom, rien ne repart");
        }
        // Le client demande à garder son album ; le studio l'accepte : plus de date, mêmes photos, même code.
        let ask = |pin: &str| c.post(format!("{}/api/g/{}/keep", cfg.url, g.id)).header("x-pin", pin).send().unwrap().status().as_u16();
        assert_eq!((ask(""), album_state(&cfg, &path).unwrap().keep), (401, None));
        assert_eq!(ask("2468"), 200);
        assert!(album_state(&cfg, &path).unwrap().keep.is_some() && album_state(&cfg, &path).unwrap().downloaded.is_some());
        let later = projects::now() + 28 * 86_400_000;
        assert_eq!(album_keep(&cfg, &path, later, true).unwrap().until, later);
        assert_eq!(projects::load(&t).unwrap().album.unwrap().until, later);
        assert_eq!(projects::load(&t).unwrap().album.unwrap().theme, "noel");
        assert!(album_state(&cfg, &path).unwrap().keep.is_none() && album_state(&cfg, &path).unwrap().downloaded.is_some(), "la demande est close, le reste ne bouge pas");
        assert!(album_keep(&cfg, &path, 5, true).is_err() && album_keep(&cfg, &path, 5, false).is_err(), "une date passée effacerait les photos");
        let seen: serde_json::Value = c.get(format!("{}/api/g/{}", cfg.url, g.id)).header("x-pin", "2468").send().unwrap().json().unwrap();
        assert_eq!((seen["expires"].as_u64(), seen["until"].as_u64(), seen["hd"].as_bool(), seen["photos"].as_array().unwrap().len()), (Some(0), Some(later), Some(true), files.len()));
        assert!(usage(&cfg).unwrap().used > z.len() as u64);
        // Une galerie de sélection n'ouvre pas les téléchargements, un album n'accepte pas de sélection.
        assert_eq!(c.post(format!("{}/api/g/{}/selection", cfg.url, g.id)).header("x-pin", "2468").json(&serde_json::json!({"picked": []})).send().unwrap().status(), 404);
        // Une photo retirée disparaît du serveur ; le lien reste le même.
        let gone_name = Path::new(&files.pop().unwrap()).file_stem().unwrap().to_string_lossy().into_owned() + ".jpg";
        let g2 = publish_album(None, &cfg, req(&files, "")).unwrap();
        assert_eq!((g2.id.clone(), g2.count as usize), (g.id.clone(), files.len()));
        assert_eq!(get(format!("/full/{}/{}", g.id, urlencode(&gone_name))).status(), 404);
        assert_eq!(get(format!("/img/{}/{}", g.id, urlencode(&gone_name))).status(), 404);
        if let Ok(out) = std::env::var("PLANCHE_TEST_OUT") {
            fs::write(out, &g2.url).unwrap();
            return;
        }
        // Téléchargement fini : la nuit, la haute définition s'efface ; l'album reste, et peut être remis en téléchargement.
        let name = g2.cover.clone();
        let (full, img) = (format!("/full/{}/{}", g.id, urlencode(&name)), format!("/img/{}/{}", g.id, urlencode(&name)));
        let night = |at: u64| { let g = format!("{}/api/admin/g/{}", cfg.url, g.id);
            // Le serveur refuse une date passée : on la pose à deux secondes, puis on l'attend.
            check(c.put(format!("{g}/until")).bearer_auth(&cfg.token).json(&serde_json::json!({ "until": at })).send()).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(2500));
            check(c.get(format!("{}/cdn-cgi/handler/scheduled?time={}", cfg.url, at + 2 * 86_400_000)).send()).unwrap(); };
        assert_eq!(get(full.clone()).status(), 200);
        let before = usage(&cfg).unwrap().used;
        night(projects::now() + 2000);
        let hd: u64 = files.iter().map(|f| fs::metadata(f).unwrap().len()).sum();
        assert!(usage(&cfg).unwrap().used <= before - hd + 1000, "la place est libérée");
        assert_eq!(ask(""), 200); // le client redemande ses photos
        assert!(album_state(&cfg, &path).unwrap().keep.is_some() && album_keep(&cfg, &path, later, true).is_err(), "effacées : il faut les renvoyer");
        let seen = || get(format!("/api/g/{}", g.id)).json::<serde_json::Value>().unwrap();
        assert_eq!((get(full.clone()).status().as_u16(), get(img.clone()).status().as_u16(), seen()["hd"].as_bool()), (404, 200, Some(false)));
        publish_album(None, &cfg, req(&files, "")).unwrap();
        assert!(album_state(&cfg, &path).unwrap().keep.is_none());
        let g4 = projects::load(&t).unwrap().album.unwrap();
        assert_eq!((get(format!("/full/{}/{}", g.id, urlencode(&g4.cover))).bytes().unwrap().to_vec(), seen()["hd"].as_bool()), (fs::read(&files[0]).unwrap(), Some(true)));
        // Le dessin de Claude arrive au client, et reste dans la fiche pour la prochaine mise à jour.
        let art = crate::album_art::Design { css: ":root{--ink:#123}".into(), motif: vec!["M0 0L9 9".into()], rows: vec![crate::album_art::Row { style: "x-duo".into(), photos: vec![3, 2], say: "Un \"mot\"".into() }], ..Default::default() };
        let d = publish_album(None, &cfg, AlbumReq { design: Some(art), ..req(&files, "") }).unwrap();
        let seen: serde_json::Value = get(format!("/api/g/{}", d.id)).json().unwrap();
        assert_eq!((seen["design"]["css"].as_str(), seen["design"]["rows"][0]["photos"][0].as_u64(), seen["design"]["motif"][0].as_str()), (Some(":root{--ink:#123}"), Some(3), Some("M0 0L9 9")));
        assert_eq!(projects::load(&t).unwrap().album.unwrap().design.unwrap().rows[0].style, "x-duo");
        // Le nouveau dessin : la graine et le style arrivent tels quels, ce qui n'est pas sûr est retiré.
        use crate::album_art::{Design, Motif, Style};
        let m = |d: &str| Motif { nom: "x".into(), d: d.into() };
        let style = Style { lettres: "Gloock".into(), fond: "vif".into(), forme: "<b>".into(), coin: 22, motifs: vec![m("M2 2L20 20"), m("M1 1\"/><script>")], ..Default::default() };
        let d = publish_album(None, &cfg, AlbumReq { design: Some(Design { seed: "graine-1".into(), style, ..Default::default() }), ..req(&files, "") }).unwrap();
        let seen: serde_json::Value = get(format!("/api/g/{}", d.id)).json().unwrap();
        assert_eq!((seen["seed"].as_str(), seen["design"].is_null(), &seen["style"]), (Some("graine-1"), true, &serde_json::json!({ "lettres": "Gloock", "fond": "vif", "coin": 22, "motifs": [{ "d": "M2 2L20 20" }] })));
        assert_eq!(projects::load(&t).unwrap().album.unwrap().design.unwrap().seed, "graine-1");
        for f in ["droit", "pinyon", "big"] {
            assert_eq!(get(format!("/font/{f}.woff2")).status(), if f == "big" { 404 } else { 200 });
        }
        album_remove(&cfg, &path).unwrap();
        assert_eq!(get(format!("/api/g/{}", g.id)).status(), 404);
        // Envoi abandonné (des photos, aucun manifeste) : gardé 6 jours, effacé après 7.
        let lost = format!("{}/api/admin/g/{}", cfg.url, new_id().unwrap());
        check(c.put(format!("{lost}/full/a.jpg")).bearer_auth(&cfg.token).header("x-crc", "1").body(vec![0u8; 5000]).send()).unwrap();
        let there = |days: u64| {
            check(c.get(format!("{}/cdn-cgi/handler/scheduled?time={}", cfg.url, projects::now() + days * 86_400_000)).send()).unwrap();
            check(c.get(format!("{lost}/have")).bearer_auth(&cfg.token).send()).unwrap().json::<serde_json::Value>().unwrap()["files"].as_object().unwrap().len()
        };
        assert_eq!((there(6), there(8)), (1, 0));
        let _ = fs::remove_dir_all(&t);
    }

    /// Prépare une galerie pour essayer la page du client dans un navigateur :
    /// PLANCHE_TEST_OUT=fichier reçoit l'adresse de la galerie (code d'accès 2468).
    #[test]
    #[ignore]
    fn publish_for_browser() {
        let Ok(out) = std::env::var("PLANCHE_TEST_OUT") else { return };
        let cfg = cfg();
        let t = std::env::temp_dir().join(format!("planche-browser-{}", new_id().unwrap()));
        let files = shoot(&t.join("01_RAW"), 14);
        projects::save(&t, &projects::Project { id: "p".into(), name: "Live".into(), ..Default::default() }).unwrap();
        let mut r = req(&t, files, Some("2468"));
        r.target = 5;
        let g = publish(None, &cfg, r).unwrap().gallery;
        fs::write(out, format!("{}\n{}\n", g.url, t.display())).unwrap();
    }

    #[test]
    fn an_album_needs_no_project() {
        let t = std::env::temp_dir().join(format!("planche-libre-{}", new_id().unwrap()));
        let (home, dir) = (t.join("app"), t.join("Exports/Awa"));
        fs::create_dir_all(&dir).unwrap();
        let d = dir.to_str().unwrap();
        let (at, mut p) = new_album(&home, d, "").unwrap();
        assert_eq!((p.name.as_str(), p.exports.as_str(), p.media.as_str()), ("Awa", d, FREE));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0, "rien n'est écrit chez le photographe");
        assert!(free_albums(&home).is_empty(), "pas encore envoyé");
        // Envoi coupé : on continue le même. Envoi fini : le suivant, même du même dossier, a son propre lien.
        p.album = Some(Gallery { id: "x".into(), ..Default::default() });
        projects::save(Path::new(&at), &p).unwrap();
        assert_eq!(new_album(&home, d, "").unwrap().0, at);
        p.album = Some(Gallery { id: "x".into(), url: "https://a/x".into(), published: 5, ..Default::default() });
        projects::save(Path::new(&at), &p).unwrap();
        let (at2, p2) = new_album(&home, d, "").unwrap();
        assert!(at2 != at && p2.album.is_none() && p2.id != p.id);
        assert_eq!(projects::load(Path::new(&at)).unwrap().album.unwrap().url, "https://a/x", "le lien envoyé ne bouge pas");
        // Depuis un projet : son nom et son type, et la fiche du projet reste comme elle est.
        let job = t.join("Mariage");
        fs::create_dir_all(&job).unwrap();
        projects::save(&job, &projects::Project { id: "m".into(), name: "Ama et Kouamé".into(), category: "mariage".into(), ..Default::default() }).unwrap();
        let p3 = new_album(&home, t.to_str().unwrap(), job.to_str().unwrap()).unwrap().1;
        assert_eq!((p3.name.as_str(), p3.category.as_str(), p3.album_of.as_str()), ("Ama et Kouamé", "mariage", job.to_str().unwrap()));
        assert!(projects::load(&job).unwrap().album.is_none());
        assert_eq!(free_albums(&home).len(), 1);
        assert!(new_album(&home, "/nulle/part", "").is_err());
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn stars_go_into_the_selection_of_each_project() {
        let t = std::env::temp_dir().join(format!("planche-sel-{}", new_id().unwrap()));
        let put = |p: &str, d: &[u8]| { let f = t.join(p); fs::create_dir_all(f.parent().unwrap()).unwrap(); fs::write(&f, d).unwrap(); f.to_string_lossy().into_owned() };
        let a1 = put("Stella/DOT/DSC_1.NEF", b"dot");
        put("Stella/DOT/DSC_1.xmp", b"<x/>");
        let a2 = put("Stella/CIVIL/DSC_1.NEF", b"civ");
        let b = put("Awa/IMG_1.CR3", b"awa");
        let in_sel = put("Awa/Sélection/IMG_9.CR3", b"deja");
        let loose = put("Vrac/P_1.ARW", b"vrac");
        for p in ["Stella", "Awa"] {
            projects::save(&t.join(p), &projects::Project { id: p.into(), name: p.into(), ..Default::default() }).unwrap();
        }
        let r = add_to_selection(&[a1.clone(), a2.clone(), b, in_sel, loose, t.join("absent.NEF").to_string_lossy().into_owned()]).unwrap();
        assert_eq!((r.copied, r.already, r.failed.len()), (4, 1, 1), "{r:?}");
        assert_eq!(PathBuf::from(&r.dest), t.join("Stella/SELECTION CLIENT STELLA"));
        let sel = t.join("Stella/SELECTION CLIENT STELLA");
        assert_eq!((fs::read(sel.join("DSC_1.NEF")).unwrap(), fs::read(sel.join("DSC_1-1.NEF")).unwrap()), (b"dot".to_vec(), b"civ".to_vec()));
        assert!(sel.join("DSC_1.xmp").exists() && !sel.join("DSC_1-1.xmp").exists());
        assert!(t.join("Awa/Sélection/IMG_1.CR3").exists() && !t.join("Awa/SELECTION CLIENT AWA").exists());
        assert!(t.join("Vrac/SELECTION CLIENT VRAC/P_1.ARW").exists());
        // Les originaux restent, et recommencer ne fait pas de doublon.
        assert!(Path::new(&a1).exists());
        let again = add_to_selection(&[a1, a2]).unwrap();
        assert_eq!((again.copied, again.already), (0, 2));
        let _ = fs::remove_dir_all(&t);
    }

    /// DSC_1.NEF de la dot et DSC_1.JPG de la fête : deux photos, deux .xmp dans la sélection.
    #[test]
    fn two_shots_of_the_same_name_keep_their_own_settings() {
        let t = std::env::temp_dir().join(format!("s8-sel-memes-{}", std::process::id()));
        let _ = fs::remove_dir_all(&t);
        let put = |p: &str, d: &str| { let f = t.join(p); fs::create_dir_all(f.parent().unwrap()).unwrap(); fs::write(&f, d).unwrap(); f.to_string_lossy().into_owned() };
        crate::drives::register({ fs::create_dir_all(&t).unwrap(); &t }, "Baladeur", "baladeur").unwrap();
        let p = "PHOTOS/MARIAGES/2026/Stella";
        fs::create_dir_all(t.join(p)).unwrap();
        projects::save(&t.join(p), &projects::Project { id: "s".into(), shoot_date: "2026-12-12".into(), ..Default::default() }).unwrap();
        let a = put(&format!("{p}/DOT/DSC_1.NEF"), "dot");
        put(&format!("{p}/DOT/DSC_1.xmp"), "réglages dot");
        let a2 = put(&format!("{p}/DOT/DSC_1.JPG"), "dot jpeg");
        let b = put(&format!("{p}/FETE/DSC_1.JPG"), "fête");
        put(&format!("{p}/FETE/DSC_1.xmp"), "réglages fête");
        let files = [a, a2, b];
        assert_eq!(add_to_selection(&files).unwrap().copied, 3);
        let sel = |n: &str| fs::read_to_string(t.join(p).join("SELECTION CLIENT STELLA").join(n)).unwrap_or_default();
        assert_eq!((sel("DSC_1.NEF"), sel("DSC_1.JPG"), sel("DSC_1.xmp")), ("dot".into(), "dot jpeg".into(), "réglages dot".into()));
        assert_eq!((sel("DSC_1-1.JPG"), sel("DSC_1-1.xmp")), ("fête".into(), "réglages fête".into()));
        assert_eq!(add_to_selection(&files).unwrap().already, 3, "une 2e fois : rien en double");
        // Une retouche : refusée, aucun 02_SELECTION dans le dossier à part.
        let r = add_to_selection(&[put("PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre/DSC_1.jpg", "fini")]).unwrap();
        assert!(r.copied == 0 && r.failed[0].contains("déjà retouchée"), "{r:?}");
        assert!(!t.join("PHOTOS RETOUCHEES/2026/Décembre/Stella - 12 décembre/02_SELECTION").exists());
        let _ = fs::remove_dir_all(&t);
    }

    /// Vidéos : envoi en morceaux repris après une coupure, lecture par morceaux, album à solder, vidéo retirée.
    #[test]
    #[ignore]
    fn films_go_online_and_come_back() {
        let cfg = cfg();
        let d = std::env::temp_dir().join(format!("s8-films-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        crate::projects::save(&d, &crate::projects::Project { name: "Films".into(), ..Default::default() }).unwrap();
        let film = |n: &str, size: &str, secs: &str, codec: &[&str]| {
            let out = d.join(n);
            let ok = std::process::Command::new("ffmpeg").args(["-v", "error", "-y", "-f", "lavfi", "-i", &format!("testsrc2=s={size}:r=25:d={secs}"), "-f", "lavfi", "-i", &format!("sine=440:d={secs}"), "-pix_fmt", "yuv420p"]).args(codec).arg(&out).status().unwrap();
            assert!(ok.success());
            out
        };
        // La seconde fait plus d'un morceau, dans un codec qu'aucun téléphone ne lit.
        let a = film("Film du mariage é.mp4", "1280x720", "3", &["-c:v", "libx264", "-preset", "ultrafast", "-crf", "18"]);
        let b = film("Teaser.mov", "1080x1920", "4", &["-c:v", "mpeg4", "-q:v", "1", "-g", "1", "-vf", "noise=alls=70:allf=t"]);
        assert!(is_h264(&a) && !is_h264(&b) && fs::metadata(&b).unwrap().len() > PART as u64, "essai trop petit : {}", fs::metadata(&b).unwrap().len());
        let one = |p: &Path, w, h, d| Film { path: p.to_string_lossy().into(), w, h, d, poster: vec![0xff, 0xd8, 0xff, 0xe0, 1, 2, 3] };
        let req = |films: Vec<Film>, locked: bool| AlbumReq { project: d.to_string_lossy().into(), files: vec![], client: "Awa".into(), date: String::new(), studio: "Studio 8".into(), design: None, locked, mark: None, due: 0, wave: String::new(), phone: String::new(), message: String::new(), thanks: String::new(), pin: String::new(), days: 14, max_go: 0, theme: String::new(), videos: films };
        let g = publish_album(None, &cfg, req(vec![one(&a, 1280, 720, 3.0), one(&b, 1080, 1920, 4.0)], false)).unwrap();
        assert_eq!((g.count, g.videos, g.files.len()), (0, 2, 2));
        let http = http_for(60).unwrap();
        let base = cfg.url.trim_end_matches('/').to_string();
        let album = |id: &str| -> serde_json::Value { http.get(format!("{base}/api/g/{id}")).send().unwrap().json().unwrap() };
        let v = album(&g.id)["videos"].clone();
        let (na, nb) = (v[0]["n"].as_str().unwrap().to_string(), v[1]["n"].as_str().unwrap().to_string());
        assert!(na.ends_with(".mp4") && nb.ends_with(".mov") && v[0]["t"] == "Film du mariage é.mp4");
        let get = |what: &str, n: &str, range: &str| { let mut r = http.get(format!("{base}/{what}/{}/{n}", g.id)); if !range.is_empty() { r = r.header("range", range); } r.send().unwrap() };
        // L'original revient à l'octet près, sous son vrai nom ; la lecture se fait par morceaux.
        let r = get("film", &nb, "");
        assert!(r.headers()["content-disposition"].to_str().unwrap().contains("Teaser.mov"));
        assert!(r.bytes().unwrap() == fs::read(&b).unwrap());
        let r = get("play", &na, "bytes=100-199");
        assert_eq!((r.status().as_u16(), r.headers()["content-type"].to_str().unwrap()), (206, "video/mp4"));
        assert!(r.bytes().unwrap() == fs::read(&a).unwrap()[100..200]);
        // La vidéo illisible au téléphone a sa copie H.264.
        let copy = d.join("copie.mp4");
        fs::write(&copy, get("play", &nb, "").bytes().unwrap()).unwrap();
        assert!(is_h264(&copy) && fs::metadata(&copy).unwrap().len() < fs::metadata(&b).unwrap().len());
        assert_eq!(get("poster", &na.replace("mp4", "jpg"), "").bytes().unwrap().len(), 7);

        // Coupure : le premier morceau est passé, le reste se fait après.
        let (key, memo) = (format!("{base}/api/admin/g/{}/film/{:016x}.mov", g.id, 7), d.join("memo.json"));
        let id: serde_json::Value = http.post(&key).bearer_auth(cfg.token.trim()).header("content-length", "0").send().unwrap().json().unwrap();
        let whole = fs::read(&b).unwrap();
        let tag: serde_json::Value = http.put(format!("{key}?id={}&part=1", urlencode(id["id"].as_str().unwrap()))).bearer_auth(cfg.token.trim()).body(whole[..PART].to_vec()).send().unwrap().json().unwrap();
        fs::write(&memo, serde_json::json!({ "id": id["id"], "parts": [tag["etag"]] }).to_string()).unwrap();
        let first = std::cell::Cell::new(None);
        send_parts(&http, &cfg, &key, &b, &memo, &|at| if first.get().is_none() { first.set(Some(at)) }).unwrap();
        assert!(first.get() == Some(PART as u64) && !memo.exists(), "le premier morceau n'est pas renvoyé");
        // Envoi oublié par le serveur : recommencé tout seul.
        fs::write(&memo, r#"{"id":"inconnu","parts":["x"]}"#).unwrap();
        send_parts(&http, &cfg, &key, &b, &memo, &|_| {}).unwrap();

        // À solder : seule la petite version se regarde, l'original ne sort pas ; une vidéo retirée disparaît.
        let g = publish_album(None, &cfg, req(vec![one(&b, 1080, 1920, 4.0)], true)).unwrap();
        assert_eq!(get("film", &nb, "").status().as_u16(), 404);
        assert_eq!(get("play", &na, "").status().as_u16(), 404);
        let low = get("play", &nb, "").bytes().unwrap();
        assert!(!low.is_empty() && low.len() < fs::metadata(&copy).unwrap().len() as usize);
        let have: serde_json::Value = http.get(format!("{base}/api/admin/g/{}/have", g.id)).bearer_auth(cfg.token.trim()).send().unwrap().json().unwrap();
        let kept: Vec<_> = have["films"].as_object().unwrap().keys().cloned().collect();
        assert!(kept.len() == 4 && kept.iter().all(|k| k.contains(&nb[..16])), "{kept:?}");
        album_unlock(&cfg, &d.to_string_lossy()).unwrap();
        assert_eq!(get("film", &nb, "").status().as_u16(), 200);
        album_remove(&cfg, &d.to_string_lossy()).unwrap();
        assert_eq!(get("play", &nb, "").status().as_u16(), 404);
        let _ = fs::remove_dir_all(&d);
    }
}

//! Sélection client en ligne : Studio 8 Sélection met des JPEG légers (avec filigrane) sur le petit
//! serveur Cloudflare du studio, le client choisit ses photos depuis un lien, et Studio 8 Sélection
//! copie les originaux choisis dans le dossier « Sélection » du projet.

use crate::captureone::is_selection;
use crate::export::{render_jpeg, Watermark};
use crate::files::Progress;
use crate::projects;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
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
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Selection {
    pub picked: Vec<String>,
    pub validated: bool,
    pub updated: u64,
    pub comment: String,
    pub opened: u64,
    pub validated_at: Option<u64>,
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
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(120))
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

pub fn publish(app: Option<&AppHandle>, cfg: &Cfg, req: PublishReq) -> Result<PublishReport, String> {
    let base = cfg.base()?;
    let root = PathBuf::from(&req.project);
    let mut proj = projects::load(&root).ok_or("projet introuvable (.planche.json)")?;
    if req.files.is_empty() {
        return Err("aucune photo à envoyer".into());
    }
    let mut g = proj.gallery.clone().unwrap_or_default();
    if g.id.is_empty() {
        g.id = new_id()?;
    }
    // Noms en ligne : nom du fichier d'origine (sans extension) + .jpg, sans doublon.
    let by_rel: BTreeMap<String, String> = g.files.iter().map(|(n, r)| (r.clone(), n.clone())).collect();
    let mut taken = std::collections::HashSet::new();
    let mut plan: Vec<(String, PathBuf, bool)> = Vec::new(); // (nom, original, déjà en ligne)
    for f in &req.files {
        let src = PathBuf::from(f);
        let r = rel(&root, &src);
        if let Some(n) = by_rel.get(&r).filter(|n| !taken.contains(*n)) {
            taken.insert(n.clone());
            plan.push((n.clone(), src, true));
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
        plan.push((name, src, false));
    }

    let client = http()?;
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
                let (name, src, online) = &plan[i];
                if !*online {
                    let res = render_jpeg(src, Some(req.max_edge), req.quality, req.watermark.as_ref()).and_then(|(buf, w, h)| {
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
                        Err(e) => failed.lock().unwrap().push((src.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(), e)),
                    }
                }
                let d = done.fetch_add(1, Ordering::SeqCst) + 1;
                if let Some(app) = app {
                    let _ = app.emit("copy-progress", Progress::new(d, total, name.clone()));
                }
            });
        }
    });
    let failed = failed.into_inner().unwrap();
    let sizes = sizes.into_inner().unwrap();
    if failed.len() == total {
        return Err(failed.first().map(|f| f.1.clone()).unwrap_or_default());
    }
    let failed_names: std::collections::HashSet<_> = failed.iter().map(|f| f.0.clone()).collect();
    let mut files = BTreeMap::new();
    let mut photos = Vec::new();
    for (name, src, online) in &plan {
        let fname = src.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        if !online && failed_names.contains(&fname) {
            continue;
        }
        let (w, h) = sizes.get(name).copied().unwrap_or((0, 0));
        photos.push(serde_json::json!({ "n": name, "w": w, "h": h }));
        files.insert(name.clone(), rel(&root, src));
    }
    let expires = if req.expires_days > 0 { projects::now() + req.expires_days as u64 * 86_400_000 } else { 0 };
    let mut m = serde_json::json!({
        "title": req.title, "studio": req.studio, "message": req.message,
        "target": req.target, "photos": photos, "expires": expires,
    });
    if let Some(pin) = &req.pin {
        m["pin"] = serde_json::Value::String(pin.trim().to_string());
    }
    check(client.put(format!("{base}/api/admin/g/{}/manifest", g.id)).bearer_auth(cfg.token.trim()).json(&m).send())?;

    g.url = format!("{base}/g/{}", g.id);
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
    if req.target > 0 && proj.deliver_count.is_none() {
        proj.deliver_count = Some(req.target);
    }
    projects::save(&root, &proj)?;
    Ok(PublishReport { gallery: g, uploaded: sizes.len(), failed })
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
    projects::save(&root, &p)
}

/// Dossier « Sélection » du projet : celui qui existe déjà, sinon 02_SELECTION.
pub fn selection_dir(root: &Path) -> PathBuf {
    if let Ok(rd) = fs::read_dir(root) {
        let mut found: Vec<PathBuf> = rd
            .flatten()
            .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
            .filter(|e| is_selection(&e.file_name().to_string_lossy()))
            .map(|e| e.path())
            .collect();
        found.sort();
        if let Some(d) = found.into_iter().next() {
            return d;
        }
    }
    root.join("02_SELECTION")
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
        let src = abs(&root, r);
        let Some(fname) = src.file_name() else { continue };
        if !src.exists() {
            missing.push(fname.to_string_lossy().into_owned());
            continue;
        }
        let target = dest.join(fname);
        let same = fs::metadata(&target).ok().zip(fs::metadata(&src).ok()).is_some_and(|(a, b)| a.len() == b.len());
        if same {
            already += 1;
        } else {
            let tmp = dest.join(format!(".{}.part", fname.to_string_lossy()));
            fs::copy(&src, &tmp).map_err(|e| format!("{} : {e}", fname.to_string_lossy()))?;
            fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
            copied += 1;
        }
        let sc = crate::xmp::sidecar(&src);
        if sc.exists() {
            if let Some(sn) = sc.file_name() {
                let _ = fs::copy(&sc, dest.join(sn));
            }
        }
    }
    // Relu juste avant l'écriture, pour ne rien écraser.
    if let Some(mut p) = projects::load(&root) {
        if let Some(gg) = p.gallery.as_mut() {
            gg.applied_at = Some(projects::now());
            gg.applied_count = (copied + already) as u32;
        }
        p.last_activity = projects::now();
        projects::save(&root, &p)?;
    }
    Ok(ApplyReport { copied, already, missing, dest: dest.to_string_lossy().into_owned() })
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
        assert!(t.join("02_SELECTION/DSC_0002.NEF").exists());
        assert!(t.join("02_SELECTION/DSC_0002.xmp").exists());
        assert!(!t.join("02_SELECTION/DSC_0001.NEF").exists());
        let again = apply(t.to_str().unwrap(), &["DSC_0002.jpg".into()]).unwrap();
        assert_eq!((again.copied, again.already), (0, 1));
        assert_eq!(projects::load(&t).unwrap().gallery.unwrap().applied_count, 1);
        let _ = fs::remove_dir_all(&t);
    }
}

#[cfg(test)]
mod live {
    use super::*;

    /// Contre un serveur lancé avec « wrangler dev » : PLANCHE_TEST_URL=http://localhost:8787 PLANCHE_TEST_TOKEN=…
    #[test]
    #[ignore]
    fn publish_select_apply_remove() {
        let cfg = Cfg { url: std::env::var("PLANCHE_TEST_URL").unwrap(), token: std::env::var("PLANCHE_TEST_TOKEN").unwrap() };
        ping(&cfg).unwrap();
        let t = std::env::temp_dir().join(format!("planche-live-{}", new_id().unwrap()));
        let raw = t.join("01_RAW");
        fs::create_dir_all(&raw).unwrap();
        for i in 0..3 {
            image::RgbImage::from_pixel(3000, 2000, image::Rgb([40 * i as u8, 90, 160])).save(raw.join(format!("IMG_{i}.jpg"))).unwrap();
        }
        projects::save(&t, &projects::Project { id: "p".into(), name: "Live".into(), ..Default::default() }).unwrap();
        let files: Vec<String> = (0..3).map(|i| raw.join(format!("IMG_{i}.jpg")).to_string_lossy().into_owned()).collect();
        let wm = Watermark { text: "© Studio".into(), logo: None, position: "center".into(), opacity: 0.4, scale: 0.4 };
        let req = PublishReq { project: t.to_string_lossy().into_owned(), files, title: "Live".into(), studio: "Studio".into(), message: String::new(), target: 2, pin: Some(String::new()), max_edge: 1200, quality: 55, watermark: Some(wm), expires_days: 30 };
        let r = publish(None, &cfg, req.clone()).unwrap();
        assert_eq!((r.uploaded, r.failed.len(), r.gallery.count), (3, 0, 3));
        // Republier ne renvoie pas les photos déjà en ligne.
        let r2 = publish(None, &cfg, req).unwrap();
        assert_eq!((r2.uploaded, r2.gallery.id.clone()), (0, r.gallery.id.clone()));
        let c = http().unwrap();
        c.post(format!("{}/api/g/{}/selection", cfg.url, r.gallery.id)).json(&serde_json::json!({"picked": ["IMG_1.jpg", "IMG_2.jpg"], "validate": true})).send().unwrap();
        let s = selection(&cfg, t.to_str().unwrap()).unwrap();
        assert!(s.validated);
        let a = apply(t.to_str().unwrap(), &s.picked).unwrap();
        assert_eq!(a.copied, 2);
        assert!(t.join("02_SELECTION/IMG_2.jpg").exists());
        reopen(&cfg, t.to_str().unwrap()).unwrap();
        assert!(!selection(&cfg, t.to_str().unwrap()).unwrap().validated);
        remove(&cfg, t.to_str().unwrap()).unwrap();
        assert!(projects::load(&t).unwrap().gallery.is_none());
        let _ = fs::remove_dir_all(&t);
    }
}

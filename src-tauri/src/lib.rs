mod ai;
mod album_art;
mod already;
mod captureone;
mod clients;
mod corbeille;
mod contact;
mod drives;
mod ecran;
mod exifinfo;
mod export;
mod files;
mod find;
mod fsops;
mod habits;
mod agent;
mod agent_memory;
mod dictation;
mod diskcheck;
mod dedupe;
mod raw;
mod diskorg;
mod online;
mod looks;
mod menage;
mod mois;
mod organize;
mod people;
mod pool;
mod preview;
mod projects;
mod quality;
mod rapports;
mod render;
mod rotate;
mod sauvegarde;
mod models;
mod scan;
mod shoots;
mod tether;
mod xmp;

use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

type R<T> = Result<T, String>;

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> R<T> + Send + 'static) -> R<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// Écrit `tmp` jusqu'au disque avant de prendre la place de `dest` : une coupure de courant ne
/// laisse pas un fichier vide.
pub(crate) fn write_safe(tmp: &Path, dest: &Path, bytes: &[u8]) -> R<()> {
    use std::io::Write;
    let write = || {
        let mut f = std::fs::File::create(tmp)?;
        f.write_all(bytes)?;
        fsops::flush(&f)?;
        drop(f);
        corbeille::patient(tmp, dest)
    };
    write().map_err(|e| e.to_string())
}

// ---------- navigation ----------

#[tauri::command]
async fn list_folder(path: String, recursive: bool) -> R<Vec<scan::Entry>> {
    blocking(move || scan::list(&path, recursive)).await
}

#[tauri::command]
async fn list_all(path: String) -> R<Vec<scan::Item>> {
    blocking(move || scan::list_all(&path)).await
}

#[tauri::command]
async fn folder_stamp(path: String, deep: bool) -> R<String> {
    blocking(move || scan::stamp(&path, deep)).await
}

/// Ouvre un fichier avec le logiciel habituel de l'ordinateur (Aperçu, Photos, DaVinci…).
#[tauri::command]
fn open_default(app: AppHandle, path: String) -> R<()> {
    use tauri_plugin_opener::OpenerExt;
    if !Path::new(&path).exists() {
        return Err("fichier introuvable".into());
    }
    app.opener().open_path(path, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_dirs(path: String) -> R<Vec<scan::Dir>> {
    blocking(move || scan::list_dirs(&path)).await
}

#[tauri::command]
fn home_dirs(app: AppHandle) -> Vec<scan::Dir> {
    let p = app.path();
    [
        ("Accueil", p.home_dir()),
        ("Bureau", p.desktop_dir()),
        ("Images", p.picture_dir()),
        ("Vidéos", p.video_dir()),
        ("Téléchargements", p.download_dir()),
    ]
    .into_iter()
    .filter_map(|(n, d)| d.ok().filter(|d| d.is_dir()).map(|d| scan::Dir { name: n.into(), path: d.to_string_lossy().into_owned() }))
    .collect()
}

#[tauri::command]
async fn make_dir(path: String) -> R<()> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&path])?;
        std::fs::create_dir_all(path).map_err(|e| e.to_string())
    })
    .await
}

// ---------- tri ----------

#[tauri::command]
async fn set_meta(paths: Vec<String>, rating: Option<i8>, label: Option<String>) -> R<()> {
    blocking(move || {
        let _use = diskorg::use_guard(&paths)?;
        let lab = label.as_deref().map(|l| if l.is_empty() { None } else { Some(l) });
        // Une fiche occupée n'empêche pas de noter les autres photos.
        let (mut bad, mut why) = (0, String::new());
        for p in paths.iter().map(Path::new) {
            let r = if p.exists() { xmp::update(p, rating, lab).map(|_| ()) } else { Err(std::io::Error::other("photo introuvable")) };
            if let Err(e) = r {
                bad += 1;
                why = format!("{} : {e}", p.file_name().unwrap_or_default().to_string_lossy());
            }
        }
        if let Some(first) = paths.first() {
            projects::touch(Path::new(first));
        }
        match bad {
            0 => Ok(()),
            1 => Err(why),
            n => Err(format!("{n} photos sur {}, dont {why}", paths.len())),
        }
    })
    .await
}

#[tauri::command]
async fn exif_info(path: String) -> R<Vec<(String, String)>> {
    blocking(move || Ok(exifinfo::info(Path::new(&path)))).await
}

/// Infos de prise de vue de plusieurs fichiers d'un coup (vidéos ignorées),
/// lues sur 6 fils et gardées en mémoire tant que le fichier ne change pas.
#[tauri::command]
async fn shot_infos(paths: Vec<String>) -> R<std::collections::HashMap<String, exifinfo::Shot>> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<HashMap<String, exifinfo::Shot>>> = OnceLock::new();
    blocking(move || {
        let cache = CACHE.get_or_init(Default::default);
        let mut out = HashMap::new();
        let mut todo = Vec::new();
        {
            let c = cache.lock().unwrap_or_else(|e| e.into_inner());
            for p in paths {
                let path = Path::new(&p);
                let ext = path.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
                if scan::kind_of(&ext) == Some("video") {
                    continue;
                }
                let Ok(md) = std::fs::metadata(path) else { continue };
                // Le XMP compte aussi : une photo tournée y garde son sens.
                let side = std::fs::metadata(xmp::sidecar(path)).map(|m| scan::ms(m.modified())).unwrap_or(0);
                let key = format!("{p}|{}|{}|{side}", md.len(), scan::ms(md.modified()));
                match c.get(&key) {
                    Some(s) => {
                        out.insert(p, s.clone());
                    }
                    None => todo.push((p, key)),
                }
            }
        }
        let next = std::sync::atomic::AtomicUsize::new(0);
        let found = Mutex::new(Vec::new());
        std::thread::scope(|sc| {
            for _ in 0..6.min(todo.len()) {
                sc.spawn(|| loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some((p, key)) = todo.get(i) else { break };
                    // Un fichier qui fait paniquer le lecteur donne une fiche vide, sans tuer le lot.
                    let s = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| exifinfo::shot(Path::new(p)))).unwrap_or_default();
                    found.lock().unwrap_or_else(|e| e.into_inner()).push((p.clone(), key.clone(), s));
                });
            }
        });
        let mut c = cache.lock().unwrap_or_else(|e| e.into_inner());
        if c.len() > 50_000 {
            c.clear();
        }
        for (p, key, s) in found.into_inner().unwrap_or_else(|e| e.into_inner()) {
            c.insert(key, s.clone());
            out.insert(p, s);
        }
        Ok(out)
    })
    .await
}

#[tauri::command]
async fn read_iptc(path: String) -> R<xmp::Iptc> {
    blocking(move || Ok(xmp::read_iptc(Path::new(&path)))).await
}

/// Écrit titre, légende, auteur, copyright, lieu et mots-clés.
/// Renvoie les fichiers en échec : [chemin, erreur].
#[tauri::command]
async fn write_iptc(paths: Vec<String>, patch: xmp::IptcPatch) -> R<Vec<(String, String)>> {
    blocking(move || {
        let _use = diskorg::use_guard(&paths)?;
        let fails = paths
            .iter()
            .filter_map(|p| xmp::update_iptc(Path::new(p), &patch).err().map(|e| (p.clone(), e.to_string())))
            .collect();
        if let Some(first) = paths.first() {
            projects::touch(Path::new(first));
        }
        Ok(fails)
    })
    .await
}

#[tauri::command]
async fn copy_files(app: AppHandle, files: Vec<String>, dest: String, pattern: Option<String>, start: Option<u32>, project: Option<String>, job: Option<String>) -> R<files::Report> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&dest])?;
        files::set_job(job.as_deref().unwrap_or(""));
        let mut rep = files::Report::default();
        let dest_p = PathBuf::from(&dest);
        let total = files.len();
        files::copy_into(
            Some(&app),
            files::CopyJob {
                files: &files,
                dest: &dest_p,
                pattern: pattern.as_deref(),
                start: start.unwrap_or(1),
                project: project.as_deref().unwrap_or(""),
            },
            0,
            total,
            &mut rep,
        );
        rep.dest = dest;
        projects::touch(&dest_p);
        Ok(rep)
    })
    .await
}

#[tauri::command]
async fn trash_files(app: AppHandle, files: Vec<String>, job: Option<String>, forever: Option<bool>) -> R<usize> {
    blocking(move || {
        let _use = diskorg::use_guard(&files)?;
        files::set_job(&job.unwrap_or_default());
        if forever == Some(true) {
            let mut last = std::time::Instant::now();
            return files::wipe(&files, &mut |done, total| {
                if done == total || last.elapsed().as_millis() > 100 {
                    last = std::time::Instant::now();
                    let _ = app.emit("copy-progress", files::Progress::new(done, total, ""));
                }
            });
        }
        files::trash(&files, &|done, total| { let _ = app.emit("copy-progress", files::Progress::new(done, total, "")); })
    })
    .await
}

/// Tableau d'équipe : chaque poste écrit l'état de ses projets dans un dossier
/// partagé (Google Drive, Dropbox, OneDrive…) et lit celui des autres.
#[tauri::command]
async fn team_publish(dir: String, member: String, data: serde_json::Value) -> R<()> {
    blocking(move || {
        let d = Path::new(&dir).join("Planche équipe");
        std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
        let name = files::sanitize(&member);
        let name = if name.is_empty() { "poste".to_string() } else { name };
        let tmp = d.join(format!(".{name}.json.tmp"));
        std::fs::write(&tmp, serde_json::to_vec_pretty(&data).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, d.join(format!("{name}.json"))).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn team_read(dir: String) -> R<Vec<serde_json::Value>> {
    blocking(move || {
        let d = Path::new(&dir).join("Planche équipe");
        let mut out = Vec::new();
        let Ok(rd) = std::fs::read_dir(&d) else { return Ok(out) };
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if n.starts_with('.') || !n.ends_with(".json") {
                continue;
            }
            // Fichier en cours de synchronisation : on l'ignore jusqu'au prochain passage.
            if let Ok(v) = std::fs::read(e.path()).map_err(|_| ()).and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).map_err(|_| ())) {
                out.push(v);
            }
        }
        Ok(out)
    })
    .await
}

#[tauri::command]
async fn c1_open(path: String) -> R<()> {
    blocking(move || captureone::open(&path)).await
}

#[tauri::command]
async fn c1_status(dir: String) -> R<std::collections::HashMap<String, &'static str>> {
    blocking(move || Ok(captureone::status(&dir))).await
}

#[tauri::command]
async fn c1_summary(path: String) -> R<captureone::Summary> {
    blocking(move || Ok(captureone::summary(&path))).await
}

#[tauri::command]
fn save_video_thumb(path: String, data: Vec<u8>) -> R<()> {
    render::save_video_thumb(Path::new(&path), &data)
}

#[tauri::command]
async fn cache_info() -> R<u64> {
    blocking(|| Ok(render::cache_size())).await
}

#[tauri::command]
async fn clear_cache() -> R<()> {
    blocking(render::clear_cache).await
}

// ---------- disques ----------

#[tauri::command]
async fn volumes() -> R<Vec<drives::Volume>> {
    blocking(|| Ok(drives::volumes())).await
}

#[tauri::command]
async fn register_drive(path: String, name: String, role: String) -> R<drives::DriveConfig> {
    blocking(move || drives::register(Path::new(&path), &name, &role)).await
}

#[tauri::command]
async fn save_drive_config(path: String, config: drives::DriveConfig) -> R<()> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&path])?;
        drives::write_config(Path::new(&path), &config)
    })
    .await
}

#[tauri::command]
async fn unused_dirs(path: String) -> R<Vec<String>> {
    blocking(move || drives::unused_dirs(Path::new(&path))).await
}

/// Examen rapide d'un disque au branchement (sans Claude, quelques secondes au plus).
#[tauri::command]
async fn disk_quick_check(path: String) -> R<diskcheck::QuickCheck> {
    blocking(move || diskcheck::quick_check(Path::new(&path))).await
}

#[tauri::command]
async fn remove_unused_dirs(path: String, dirs: Vec<String>) -> R<usize> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&path])?;
        drives::remove_unused(Path::new(&path), &dirs)
    })
    .await
}

#[tauri::command]
async fn ensure_tree(path: String, year: i32, month: u32, day: u32) -> R<u32> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&path])?;
        drives::ensure_tree(Path::new(&path), year, month, day)
    })
    .await
}

// ---------- projets ----------

#[tauri::command]
async fn list_projects() -> R<Vec<projects::ProjectEntry>> {
    blocking(|| Ok(projects::list_all())).await
}

#[tauri::command]
async fn update_project(path: String, patch: serde_json::Map<String, serde_json::Value>) -> R<()> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&path])?;
        // On fusionne seulement les champs modifiés dans la version sur le disque,
        // pour ne pas écraser un changement fait ailleurs avec des données périmées.
        projects::update(Path::new(&path), patch)
    })
    .await
}

/// « Ne plus suivre » : enlève la fiche du projet, sans toucher aux fichiers.
#[tauri::command]
async fn untrack_project(path: String) -> R<()> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&path])?;
        projects::untrack(Path::new(&path))
    })
    .await
}

/// « Corriger » une fiche posée sur un dossier de rangement : données rattachées à la séance
/// choisie (`target`), ou fiche simplement mise de côté.
#[tauri::command]
async fn fix_misplaced_project(path: String, target: Option<String>) -> R<()> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&path])?;
        projects::fix_misplaced(Path::new(&path), target.as_deref().map(Path::new))
    })
    .await
}

/// Ce que la recherche des projets a corrigé depuis la dernière fois (affiché une fois).
#[tauri::command]
fn project_repairs() -> projects::RepairSummary {
    projects::take_repairs()
}

#[tauri::command]
async fn track_project(path: String, category: String, media: String) -> R<projects::Project> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&path])?;
        projects::track(Path::new(&path), &category, &media, None)
    })
    .await
}

#[tauri::command]
async fn project_of(path: String) -> R<Option<(String, projects::Project)>> {
    blocking(move || {
        let found = projects::find_root(Path::new(&path)).and_then(|root| projects::load(&root).map(|p| (root, p)));
        Ok(found.map(|(root, p)| (root.to_string_lossy().into_owned(), p)))
    })
    .await
}

#[tauri::command]
async fn scan_source(path: String) -> R<Vec<projects::SourceFile>> {
    blocking(move || projects::scan_source(&path)).await
}

/// Photos de la carte déjà présentes sur ces disques. `null` : une recherche plus récente a pris la suite.
#[tauri::command]
async fn source_doubles(source: String, files: Vec<(String, u64)>, roots: Vec<String>) -> R<Option<Vec<already::Double>>> {
    blocking(move || {
        let roots: Vec<_> = roots.into_iter().map(std::path::PathBuf::from).collect();
        Ok(already::find(std::path::Path::new(&source), &files, &roots))
    })
    .await
}

/// Où ira la copie, avant de copier : rien n'est créé.
#[tauri::command]
async fn import_places(req: projects::ImportReq) -> R<projects::Places> {
    blocking(move || projects::places(&req)).await
}

#[tauri::command]
async fn prepare_project(req: projects::ImportReq) -> R<(String, String)> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&req.drive])?;
        projects::prepare(&req)
    })
    .await
}

#[tauri::command]
async fn tether_info() -> R<tether::CameraInfo> {
    blocking(|| Ok(tether::camera_info())).await
}

#[tauri::command]
async fn tether_start(app: tauri::AppHandle, req: tether::TetherReq) -> R<()> {
    blocking(move || tether::start(app, req)).await
}

#[tauri::command]
async fn tether_stop() -> R<()> {
    blocking(|| {
        tether::stop();
        Ok(())
    })
    .await
}

#[tauri::command]
fn warm_cache(paths: Vec<String>, previews: bool, keep: Option<bool>) {
    render::warm(paths, previews, keep.unwrap_or(false));
}

/// Ouvre Réglages Système → Confidentialité → Accès complet au disque (Mac).
#[tauri::command]
fn open_disk_access_settings() {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
        .status();
}

#[tauri::command]
fn tether_running() -> bool {
    tether::running()
}

#[tauri::command]
async fn tether_trigger() -> R<()> {
    blocking(tether::trigger).await
}

#[tauri::command]
async fn tether_live(on: bool) -> R<()> {
    blocking(move || tether::live(on)).await
}

#[tauri::command]
async fn tether_settings() -> R<Vec<tether::CamSetting>> {
    blocking(tether::settings).await
}

#[tauri::command]
async fn tether_set(key: String, value: String) -> R<()> {
    blocking(move || tether::set(key, value)).await
}

/// Mise au point depuis l'ordinateur : 0 = autofocus, sinon un pas (négatif : plus près).
#[tauri::command]
async fn tether_focus(step: i32) -> R<()> {
    blocking(move || tether::focus(step)).await
}

/// Ferme le logiciel qui garde l'appareil, le temps de le prendre.
#[tauri::command]
async fn tether_take(app: AppHandle) -> R<()> {
    blocking(move || tether::take(&app)).await
}

/// Place libre sur le disque d'un dossier (octets).
#[tauri::command]
async fn disk_room(path: String) -> R<Option<u64>> {
    blocking(move || Ok(fsops::free_space(Path::new(&path)))).await
}

/// Visages d'une photo (x, y, largeur, hauteur, en parts de l'image), pour mesurer leur exposition.
#[tauri::command]
async fn face_zones(path: String) -> R<Vec<[f32; 4]>> {
    blocking(move || people::face_boxes(&render::load(Path::new(&path), 960)?.to_rgb8())).await
}

#[tauri::command]
async fn tether_download(app: AppHandle, dest: String, only_new: bool, pattern: Option<String>) -> R<u32> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&dest])?;
        tether::download(app, dest, only_new, pattern)
    })
    .await
}

#[tauri::command]
async fn source_unsupported(path: String) -> R<Vec<(String, usize)>> {
    blocking(move || Ok(scan::unsupported(&path))).await
}

#[tauri::command]
async fn import_shoot(app: AppHandle, req: projects::ImportReq, job: Option<String>) -> R<projects::ImportResult> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&req.drive])?;
        files::set_job(job.as_deref().unwrap_or("")); projects::import(Some(&app), req)
    })
    .await
}

#[tauri::command]
async fn archive_project(app: AppHandle, path: String, archive: String, job: Option<String>) -> R<files::Report> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&path, &archive])?;
        files::set_job(job.as_deref().unwrap_or("")); projects::archive(Some(&app), Path::new(&path), Path::new(&archive))
    })
    .await
}

#[tauri::command]
async fn export_jpeg(app: AppHandle, req: export::ExportReq, job: Option<String>) -> R<export::ExportReport> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&req.dest])?;
        files::set_job(job.as_deref().unwrap_or("")); export::export(Some(&app), req)
    })
    .await
}

// ---------- dossiers : déplacer, copier, renommer, supprimer, livraison ----------

#[tauri::command]
async fn move_paths(app: AppHandle, items: Vec<String>, dest: String, job: Option<String>) -> R<fsops::OpReport> {
    blocking(move || {
        let _use = diskorg::use_guard(&items.iter().chain([&dest]).collect::<Vec<_>>())?;
        files::set_job(job.as_deref().unwrap_or("")); fsops::move_paths(Some(&app), &items, &dest)
    })
    .await
}

#[tauri::command]
async fn copy_paths(app: AppHandle, items: Vec<String>, dest: String, job: Option<String>) -> R<fsops::OpReport> {
    blocking(move || {
        let _use = diskorg::use_guard(&items.iter().chain([&dest]).collect::<Vec<_>>())?;
        files::set_job(job.as_deref().unwrap_or("")); fsops::copy_paths(Some(&app), &items, &dest)
    })
    .await
}

#[tauri::command]
async fn undo_moves(moves: Vec<(String, String)>) -> R<usize> {
    blocking(move || {
        let _use = diskorg::use_guard(&moves.iter().flat_map(|(a, b)| [a, b]).collect::<Vec<_>>())?;
        fsops::undo_moves(&moves)
    })
    .await
}

#[tauri::command]
fn rename_path(path: String, name: String) -> R<String> {
    let _use = diskorg::use_guard(&[&path])?;
    fsops::rename(&path, &name)
}

#[tauri::command]
fn new_folder(parent: String, name: String) -> R<String> {
    let _use = diskorg::use_guard(&[&parent])?;
    fsops::new_folder(&parent, &name)
}

#[tauri::command]
async fn dir_stats(path: String) -> R<fsops::DirStats> {
    blocking(move || Ok(fsops::dir_stats(&path))).await
}

#[tauri::command]
async fn delete_dir(path: String, permanent: bool) -> R<()> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&path])?;
        fsops::delete_dir(&path, permanent)
    })
    .await
}

/// « + Nouveau client » : dossiers photo et / ou vidéo d'un client (créés ou retrouvés).
#[tauri::command]
async fn create_client(req: clients::ClientReq) -> R<clients::Dirs> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&req.drive])?;
        clients::create(&req)
    })
    .await
}

#[tauri::command]
async fn list_clients(drive: String) -> R<Vec<clients::Client>> {
    blocking(move || clients::list(&drive)).await
}

/// « Ça, c'est Stella » : ce qui serait rangé, sans toucher à rien.
#[tauri::command]
async fn assign_preview(req: clients::ClientReq) -> R<clients::AssignReport> {
    blocking(move || clients::preview(&req)).await
}

#[tauri::command]
async fn assign_to_client(app: AppHandle, req: clients::ClientReq, job: Option<String>) -> R<clients::AssignReport> {
    diskorg::ensure_free(&[&req.drive])?;
    diskorg::ensure_free(req.paths.as_slice())?;
    blocking(move || { files::set_job(job.as_deref().unwrap_or("")); clients::assign(Some(&app), &req) }).await
}

/// Copie des photos (et leur .xmp) dans la sélection de leur projet, pour Capture One.
#[tauri::command]
async fn add_to_selection(files: Vec<String>) -> R<online::SelectionReport> {
    blocking(move || {
        let _use = diskorg::use_guard(&files)?;
        online::add_to_selection(&files)
    })
    .await
}

/// Retouches ou exports restés dans un dossier, à vérifier avant de le supprimer.
#[tauri::command]
async fn exports_inside(dir: String) -> R<clients::Inside> {
    blocking(move || clients::exports_inside(&dir)).await
}

/// Met ces retouches à l'abri dans le dossier à part.
#[tauri::command]
async fn rescue_exports(dir: String) -> R<clients::Rescued> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&dir])?;
        clients::rescue_exports(&dir)
    })
    .await
}

/// Dossier à part des photos retouchées (ou vidéos finales) d'un projet, créé s'il manque.
#[tauri::command]
async fn delivery_folder(project: String) -> R<String> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&project])?;
        fsops::delivery_folder(&project)
    })
    .await
}

#[tauri::command]
async fn check_delivery(project: String, selection: Option<String>, delivery: Option<String>) -> R<fsops::DeliveryCheck> {
    blocking(move || Ok(fsops::check_delivery(&project, selection.as_deref(), delivery.as_deref()))).await
}

#[tauri::command]
async fn agent_send(app: AppHandle, key: String, message: String, context: String) -> R<()> {
    agent::send(app, key, message, context).await
}

#[tauri::command]
fn agent_confirm(id: u64, ok: bool) {
    agent::answer(id, ok)
}

#[tauri::command]
fn start_dictation(app: AppHandle) -> R<bool> {
    dictation::start(&app)
}

#[tauri::command]
fn agent_stop() {
    agent::stop()
}

#[tauri::command]
fn agent_reset() {
    agent::reset()
}

/// Conversation d'avant la fermeture et tâches interrompues, pour l'onglet Assistant.
#[tauri::command]
fn agent_memory() -> agent_memory::View {
    agent_memory::view()
}

/// Tâche interrompue : « resumed » (Reprendre) ou « ignored » (Ignorer).
#[tauri::command]
fn agent_task_status(id: u64, status: String) {
    agent::task_status(id, &status)
}

#[tauri::command]
async fn delivered_in(dir: String) -> R<Vec<String>> {
    blocking(move || Ok(fsops::delivered_in(&dir))).await
}

// ---------- sélection client en ligne ----------

#[tauri::command]
async fn online_ping(cfg: online::Cfg) -> R<()> {
    blocking(move || online::ping(&cfg)).await
}

#[tauri::command]
async fn gallery_preview(files: Vec<String>, max_edge: u32, quality: u8, watermark: Option<export::Watermark>) -> R<tauri::ipc::Response> {
    blocking(move || online::preview(&files, max_edge, quality, watermark.as_ref())).await.map(tauri::ipc::Response::new)
}

#[tauri::command]
async fn gallery_publish(app: AppHandle, cfg: online::Cfg, req: online::PublishReq, job: Option<String>) -> R<online::PublishReport> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&req.project])?;
        files::set_job(job.as_deref().unwrap_or("")); online::publish(Some(&app), &cfg, req)
    })
    .await
}

#[tauri::command]
async fn album_publish(app: AppHandle, cfg: online::Cfg, req: online::AlbumReq, job: Option<String>) -> R<online::Gallery> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&req.project])?;
        files::set_job(job.as_deref().unwrap_or(""));
        online::publish_album(Some(&app), &cfg, req)
    }).await
}

fn albums_home(app: &AppHandle) -> R<PathBuf> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("albums"))
}

/// Fiche d'un nouvel album : un nouvel envoi a toujours son propre lien.
#[tauri::command]
fn album_new(app: AppHandle, dir: String, project: String) -> R<(String, projects::Project)> {
    online::new_album(&albums_home(&app)?, &dir, &project)
}

#[tauri::command]
fn albums_free(app: AppHandle) -> R<Vec<(String, projects::Project)>> {
    Ok(online::free_albums(&albums_home(&app)?))
}

#[tauri::command]
async fn album_state(cfg: online::Cfg, project: String) -> R<online::Selection> {
    blocking(move || online::album_state(&cfg, &project)).await
}

/// Ce dossier est-il parmi des photos déjà finies (PHOTO RETOUCHE, LIVRAISON…) ?
#[tauri::command]
fn finished_place(dir: String) -> bool {
    shoots::in_exports(std::path::Path::new(&dir)).is_some()
}

#[tauri::command]
async fn album_keep(cfg: online::Cfg, project: String, date: u64, until: bool) -> R<online::Gallery> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&project])?;
        online::album_keep(&cfg, &project, date, until)
    })
    .await
}

#[tauri::command]
async fn album_unlock(cfg: online::Cfg, project: String) -> R<online::Gallery> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&project])?;
        online::album_unlock(&cfg, &project)
    })
    .await
}

#[tauri::command]
async fn album_remove(cfg: online::Cfg, project: String) -> R<()> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&project])?;
        online::album_remove(&cfg, &project)
    })
    .await
}

#[tauri::command]
async fn spaces(cfg: online::Cfg) -> R<online::Loyalty> {
    blocking(move || online::spaces(&cfg)).await
}

#[tauri::command]
async fn loyalty_save(cfg: online::Cfg, card: online::Loyalty) -> R<()> {
    blocking(move || online::save_loyalty(&cfg, &card)).await
}

#[tauri::command]
async fn space_add(cfg: online::Cfg, albums: Vec<String>, slug: String, name: String) -> R<online::Space> {
    blocking(move || {
        let _use = diskorg::use_guard(&albums.iter().collect::<Vec<_>>())?;
        online::space_add(&cfg, &albums, &slug, &name)
    })
    .await
}

#[tauri::command]
async fn space_drop(cfg: online::Cfg, project: String) -> R<online::Gallery> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&project])?;
        online::space_drop(&cfg, &project)
    })
    .await
}

#[tauri::command]
async fn online_usage(cfg: online::Cfg) -> R<online::Usage> {
    blocking(move || online::usage(&cfg)).await
}

#[tauri::command]
async fn gallery_selection(cfg: online::Cfg, project: String) -> R<online::Selection> {
    blocking(move || online::selection(&cfg, &project)).await
}

#[tauri::command]
async fn gallery_apply(project: String, picked: Vec<String>) -> R<online::ApplyReport> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&project])?;
        online::apply(&project, &picked)
    })
    .await
}

#[tauri::command]
async fn gallery_notes(project: String, notes: std::collections::BTreeMap<String, online::Remark>) -> R<()> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&project])?;
        online::keep_notes(&project, notes)
    })
    .await
}

#[tauri::command]
async fn gallery_mark(project: String, picked: Vec<String>) -> R<()> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&project])?;
        online::mark(&project, &picked)
    })
    .await
}

#[tauri::command]
async fn gallery_reopen(cfg: online::Cfg, project: String) -> R<()> {
    blocking(move || online::reopen(&cfg, &project)).await
}

#[tauri::command]
async fn gallery_remove(cfg: online::Cfg, project: String) -> R<()> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&project])?;
        online::remove(&cfg, &project)
    })
    .await
}

// ---------- rotation, planche contact ----------

/// Pivote des photos sans perte (1 = 90° à droite, -1 = 90° à gauche, 2 = 180°).
/// Renvoie les fichiers en échec : [chemin, message].
#[tauri::command]
async fn rotate_files(paths: Vec<String>, turns: i32) -> R<Vec<(String, String)>> {
    blocking(move || {
        let _use = diskorg::use_guard(&paths)?;
        Ok(rotate::rotate(&paths, turns))
    })
    .await
}

/// Planche contact PDF : renvoie le chemin du PDF écrit (jamais par-dessus un fichier existant).
#[tauri::command]
async fn contact_sheet(app: AppHandle, paths: Vec<String>, dest: String, opts: contact::ContactOpts, job: Option<String>) -> R<String> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&dest])?;
        files::set_job(job.as_deref().unwrap_or(""));
        contact::contact_sheet(&paths, &dest, &opts, |i, n| {
            let _ = app.emit("copy-progress", files::Progress::new(i, n, ""));
        })
    })
    .await
}

// ---------- Looks (Studio 8) ----------

#[tauri::command]
async fn looks_read(path: String, start: Option<u64>, len: Option<u64>) -> R<tauri::ipc::Response> {
    blocking(move || looks::read(&path, start.zip(len))).await.map(tauri::ipc::Response::new)
}

/// Octets bruts ; chemin (encodé) et ajout à la suite dans l'en-tête.
#[tauri::command]
async fn looks_write(request: tauri::ipc::Request<'_>) -> R<()> {
    let tauri::ipc::InvokeBody::Raw(b) = request.body() else { return Err("rien à écrire".into()) };
    let head = |n: &str| request.headers().get(n).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let path = looks::full(&percent_encoding::percent_decode_str(&head("path")).decode_utf8_lossy())?;
    let _use = diskorg::use_guard(&[&path])?;
    looks::write(&path, head("append") == "1", b)
}

/// Photo rendue par Looks (JPEG, octets bruts) : réduite et signée selon `opts` (en-tête). Avec un dossier, elle
/// y est écrite sans rien remplacer et son chemin est rendu ; sans dossier, l'image elle-même, pour l'aperçu.
#[tauri::command]
async fn looks_finish(request: tauri::ipc::Request<'_>) -> R<tauri::ipc::Response> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Opts {
        dir: Option<String>,
        #[serde(default)]
        name: String,
        max_edge: Option<u32>,
        frame: Option<export::Frame>,
        quality: u8,
        watermark: Option<export::Watermark>,
    }
    let tauri::ipc::InvokeBody::Raw(b) = request.body() else { return Err("rien à écrire".into()) };
    let head = request.headers().get("opts").and_then(|v| v.to_str().ok()).unwrap_or("");
    let o: Opts = serde_json::from_str(&percent_encoding::percent_decode_str(head).decode_utf8_lossy()).map_err(|e| e.to_string())?;
    let b = b.clone();
    blocking(move || {
        let out = export::finish_look(&b, o.frame.as_ref(), o.max_edge, o.quality, o.watermark.as_ref())?;
        let Some(dir) = o.dir else { return Ok(tauri::ipc::Response::new(out)) };
        let _use = diskorg::use_guard(&[&dir])?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("Création du dossier impossible : {e}"))?;
        let name: String = o.name.chars().map(|c| if "/\\:*?\"<>|".contains(c) { '_' } else { c }).collect();
        let to = export::unique(std::path::Path::new(&dir).join(name));
        std::fs::write(&to, out).map_err(|e| e.to_string())?;
        Ok(tauri::ipc::Response::new(to.to_string_lossy().into_owned().into_bytes()))
    })
    .await
}

/// Polices installées sur cet ordinateur, pour le filigrane.
#[tauri::command]
async fn fonts() -> R<Vec<export::FontInfo>> {
    blocking(|| Ok(export::fonts())).await
}

/// Dossier du mois parmi les photos retouchées du même disque (rien n'est créé).
#[tauri::command]
async fn exports_month(app: AppHandle, dir: String, year: i32, month: u32) -> R<String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    blocking(move || Ok(shoots::exports_month(std::path::Path::new(&dir), &home, year, month.clamp(1, 12)).to_string_lossy().into_owned())).await
}

#[tauri::command]
async fn looks_fs(op: String, a: String, b: Option<String>) -> R<serde_json::Value> {
    blocking(move || {
        let _use = match (op.as_str(), &b) {
            ("rename", Some(b)) => Some(diskorg::use_guard(&[&a, b])?),
            _ => None,
        };
        looks::fs_op(&op, &a, b.as_deref())
    })
    .await
}

/// Copie de travail d'une photo que Looks ne sait pas lire (RAW), à l'écart des dossiers de photos.
#[tauri::command]
async fn looks_copy(source: String, replace: Option<(String, u64)>) -> R<(String, String)> {
    blocking(move || {
        let _use = diskorg::use_guard(&[&source])?;
        let dir = looks::work_dir(&render::CACHE_DIR.get().ok_or("cache indisponible")?.join("looks"), &source)?;
        raw::copy(Path::new(&source), Path::new(&dir), replace)
    })
    .await
}

/// Rotation faite dans l'application et notée seulement à côté du fichier (0 : aucune).
#[tauri::command]
async fn looks_turned(path: String) -> R<u8> {
    blocking(move || {
        let p = Path::new(&path);
        Ok(xmp::orientation(p).filter(|o| *o != render::file_orientation(p)).unwrap_or(0))
    })
    .await
}

#[tauri::command]
async fn looks_run(args: Vec<String>) -> R<serde_json::Value> {
    blocking(move || looks::run(&args)).await
}

// ---------- Claude ----------

#[tauri::command]
async fn ai_suggest_import(key: String, files: Vec<String>, hint: String) -> R<ai::ImportSuggestion> {
    ai::suggest_import(&key, &files, &hint).await
}

/// Claude regarde les photos et dessine l'album de ce client. Rien n'est envoyé en ligne ici.
#[tauri::command]
async fn album_design(key: String, ask: album_art::Ask) -> R<album_art::Drawn> {
    album_art::draw(&key, ask).await
}

#[tauri::command]
async fn ai_places(key: String, covers: Vec<String>) -> R<ai::PlaceNames> {
    ai::places(&key, &covers).await
}

#[tauri::command]
async fn ai_review(key: String, paths: Vec<String>, brief: String) -> R<ai::Review> {
    ai::review(&key, &paths, &brief).await
}

/// Un lot de 40 photos au plus ; `model` = "claude-haiku-5-5" ou "claude-opus-5-5".
/// `pass` (mode mixte) : « tri » = 1re passe Haiku, « choix » = 2e passe Opus ; absent = tri simple.
#[tauri::command]
async fn ai_review_batch(
    key: String,
    model: String,
    paths: Vec<String>,
    brief: String,
    local_flags: Vec<String>,
    pass: Option<String>,
) -> R<ai::BatchReview> {
    ai::review_batch(&key, &model, &paths, &brief, &local_flags, ai::Pass::parse(pass.as_deref())).await
}

// ---------- réglages ----------

fn settings_path(app: &AppHandle) -> R<PathBuf> {
    let d = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d.join("reglages.json"))
}

fn valid_settings(p: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok().filter(Value::is_object)
}

/// Fichier abîmé : on reprend la copie d'avant. Sinon l'interface repartirait des valeurs par
/// défaut et les écrirait par-dessus les clés et les clients.
fn read_settings(p: &Path) -> Value {
    valid_settings(p).or_else(|| valid_settings(&p.with_extension("json.bak"))).unwrap_or(Value::Null)
}

fn write_settings(p: &Path, value: &Value) -> R<()> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    // La copie de secours ne garde que des réglages qui se relisent.
    if valid_settings(p).is_some() {
        let _ = std::fs::copy(p, p.with_extension("json.bak"));
    }
    write_safe(&p.with_extension("tmp"), p, &bytes)
}

#[tauri::command]
fn load_settings(app: AppHandle) -> Value {
    settings_path(&app).map(|p| read_settings(&p)).unwrap_or(Value::Null)
}

#[tauri::command]
fn save_settings(app: AppHandle, value: Value) -> R<()> {
    write_settings(&settings_path(&app)?, &value)
}

// ---------- une seule application ouverte (Windows ; le Mac s'en charge) ----------

/// Tenu tant que l'application tourne : ouverte deux fois, chaque fenêtre effacerait les réglages de l'autre.
static ALONE: std::sync::Mutex<Option<std::fs::File>> = std::sync::Mutex::new(None);

/// Créé par la seconde ouverture, enlevé par la première : « montre ta fenêtre ».
fn show_file(dir: &Path) -> PathBuf {
    dir.join("studio8-selection.montrer")
}

/// Faux : l'application est déjà ouverte. `wait` : après une mise à jour, l'ancienne finit de se fermer.
fn first_instance(dir: &Path, wait: std::time::Duration) -> bool {
    let show = show_file(dir);
    let Ok(f) = std::fs::OpenOptions::new().write(true).create(true).truncate(false).open(dir.join("studio8-selection.lock")) else { return true };
    let taken = || matches!(f.try_lock(), Err(std::fs::TryLockError::WouldBlock));
    if taken() {
        let _ = std::fs::write(&show, b"");
        let t = std::time::Instant::now();
        while taken() {
            // Demande vue par l'autre fenêtre, ou plus personne pour répondre.
            if !show.exists() || t.elapsed() > wait {
                return false;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
    let _ = std::fs::remove_file(&show);
    *ALONE.lock().unwrap_or_else(|e| e.into_inner()) = Some(f);
    true
}

fn watch_second_opening(app: AppHandle) {
    std::thread::spawn(move || {
        let show = show_file(&std::env::temp_dir());
        loop {
            std::thread::sleep(std::time::Duration::from_millis(300));
            if std::fs::remove_file(&show).is_ok() {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
        }
    });
}

/// Surveille les disques branchés/débranchés et prévient l'interface.
fn watch_volumes(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last: Vec<String> = Vec::new();
        let mut started = false;
        loop {
            let mut now: Vec<String> = drives::mounted().into_iter().map(|(_, p)| p.to_string_lossy().into_owned()).collect();
            now.sort();
            if now != last {
                let added: Vec<String> = now.iter().filter(|p| !last.contains(p)).cloned().collect();
                let first = !started;
                last = now;
                let _ = app.emit("volumes-changed", serde_json::json!({ "added": added, "initial": first }));
            }
            started = true;
            std::thread::sleep(std::time::Duration::from_secs(3));
        }
    });
}

/// « Studio 8 Sélection.app » (l'ancien nom) → « Sixtine Studio 8.app », à côté. La mise à jour change le
/// contenu de l'application mais pas son nom dans le dossier Applications.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn new_name(exe: &Path) -> Option<(PathBuf, PathBuf)> {
    let app = exe.ancestors().nth(3)?;
    let name = app.file_name()?.to_str()?;
    // L'accent s'écrit de deux façons selon le disque.
    (name.starts_with("Studio 8 S") && name.ends_with("lection.app")).then(|| (app.to_path_buf(), app.with_file_name("Sixtine Studio 8.app")))
}

/// Vrai : renommée, et rouverte sous son nouveau nom.
#[cfg(target_os = "macos")]
fn renamed() -> bool {
    use std::os::unix::process::CommandExt;
    let Some((exe, (old, new))) = std::env::current_exe().ok().and_then(|e| new_name(&e).map(|n| (e, n))) else { return false };
    if new.exists() || std::fs::rename(&old, &new).is_err() {
        return false;
    }
    // L'ancien démarrage automatique ouvrait l'ancien nom ; l'interface le remet.
    if let Some(h) = std::env::var_os("HOME") {
        let _ = std::fs::remove_file(Path::new(&h).join("Library/LaunchAgents/Studio 8 Sélection.plist"));
    }
    if std::process::Command::new("/usr/bin/open").arg("-n").arg(&new).status().is_ok_and(|s| s.success()) {
        return true;
    }
    let Ok(inside) = exe.strip_prefix(&old) else { return false };
    let _ = std::process::Command::new(new.join(inside)).exec();
    false
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    rapports::attraper_paniques();
    #[cfg(target_os = "macos")]
    if renamed() {
        return;
    }
    if cfg!(windows) && !first_instance(&std::env::temp_dir(), std::time::Duration::from_secs(3)) {
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .setup(|app| {
            let cache = app.path().app_cache_dir()?;
            std::fs::create_dir_all(cache.join("thumbs"))?;
            std::fs::create_dir_all(cache.join("previews"))?;
            let _ = render::CACHE_DIR.set(cache);
            // Copies des fichiers déposés sur un album (src/films.ts) : gardées un mois.
            std::thread::spawn(|| {
                let old = |e: &std::fs::DirEntry| e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|d| d.as_secs() > 30 * 86400);
                for e in std::fs::read_dir(std::env::temp_dir().join("studio8-depot")).into_iter().flatten().flatten().filter(old) {
                    let _ = std::fs::remove_dir_all(e.path());
                }
            });
            if let Ok(d) = app.path().app_config_dir() {
                let _ = std::fs::create_dir_all(&d);
                let _ = projects::REGISTRY.set(d.join("projets-suivis.json"));
                agent_memory::init(d.join("assistant-memoire.json"));
                rapports::demarrer(app.handle(), &d);
            }
            if let Ok(r) = app.path().resource_dir() {
                let _ = render::RESOURCES.set(r.clone());
                let _ = tether::RESOURCES.set(r);
            }
            std::thread::spawn(render::prune_previews);
            watch_volumes(app.handle().clone());
            if cfg!(windows) {
                watch_second_opening(app.handle().clone());
            }
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("thumb", |_ctx, req, res| render::handle(render::Kind::Thumb, req, res))
        .register_asynchronous_uri_scheme_protocol("preview", |_ctx, req, res| render::handle(render::Kind::Preview, req, res))
        .register_asynchronous_uri_scheme_protocol("full", |_ctx, req, res| render::handle(render::Kind::Full, req, res))
        .register_asynchronous_uri_scheme_protocol("media", |_ctx, req, res| render::handle_media(req, res))
        .on_window_event(ecran::evenement)
        .invoke_handler(rapports::suivre(tauri::generate_handler![
            list_folder,
            list_all,
            folder_stamp,
            open_default,
            list_dirs,
            home_dirs,
            make_dir,
            set_meta,
            exif_info,
            shot_infos,
            quality::quality_analyze,
            quality::quality_cancel,
            people::looks_model,
            people::people_analyze,
            people::people_meet,
            people::people_split,
            people::people_split_stop,
            people::people_known,
            ai_places,
            mois::months_view,
            mois::months_photos,
            mois::months_scan,
            mois::months_stop,
            mois::months_update,
            mois::months_owners,
            mois::months_forget,
            find::find_names,
            find::find_stop,
            find::scene_estimate,
            find::scene_prepare,
            find::scene_stop,
            find::scene_state,
            find::scene_words,
            find::scene_search,
            album_design,
            people::people_stop,
            people::people_name,
            people::people_differ,
            people::people_correct,
            people::people_forget,
            people::people_all,
            people::people_where,
            people::people_photos,
            people::people_scan,
            people::people_scan_stop,
            diskorg::reunir::reunir_find,
            diskorg::reunir::reunir_plan,
            diskorg::reunir::reunir_apply,
            diskorg::reunir::reunir_homes,
            diskorg::reunir::reunir_cuts,
            read_iptc,
            write_iptc,
            copy_files,
            trash_files,
            c1_open,
            c1_status,
            team_publish,
            team_read,
            c1_summary,
            save_video_thumb,
            cache_info,
            clear_cache,
            volumes,
            register_drive,
            save_drive_config,
            ensure_tree,
            unused_dirs,
            remove_unused_dirs,
            disk_quick_check,
            list_projects,
            update_project,
            track_project,
            untrack_project,
            fix_misplaced_project,
            project_repairs,
            project_of,
            scan_source,
            source_unsupported,
            prepare_project,
            tether_info,
            tether_start,
            tether_stop,
            tether_running,
            tether_trigger,
            tether_live,
            tether_settings,
            tether_set,
            tether_focus,
            tether_take,
            disk_room,
            face_zones,
            tether_download,
            open_disk_access_settings,
            warm_cache,
            import_shoot,
            import_places,
            source_doubles,
            archive_project,
            export_jpeg,
            online_ping,
            move_paths,
            copy_paths,
            undo_moves,
            rename_path,
            new_folder,
            dir_stats,
            delete_dir,
            check_delivery,
            delivery_folder,
            create_client,
            list_clients,
            assign_preview,
            assign_to_client,
            add_to_selection,
            exports_inside,
            rescue_exports,
            delivered_in,
            agent_send,
            agent_confirm,
            agent_stop,
            start_dictation,
            agent_reset,
            agent_memory,
            agent_task_status,
            gallery_preview,
            gallery_publish,
            album_publish,
            album_new,
            albums_free,
            album_state,
            album_remove,
            album_keep,
            album_unlock,
            finished_place,
            online_usage,
            spaces,
            loyalty_save,
            space_add,
            space_drop,
            gallery_selection,
            gallery_apply,
            gallery_mark,
            gallery_notes,
            gallery_reopen,
            gallery_remove,
            ai_suggest_import,
            ai_review,
            ai_review_batch,
            ai::ai_merge_mixed,
            models::set_ai_prefs,
            rotate_files,
            contact_sheet,
            looks_read,
            looks_write,
            looks_finish,
            fonts,
            exports_month,
            looks_fs,
            looks_run,
            looks_turned,
            looks_copy,
            organize::organize_propose,
            organize::organize_apply,
            diskorg::diskorg_scan,
            diskorg::diskorg_new_units,
            diskorg::diskorg_cancel,
            diskorg::diskorg_estimate,
            diskorg::diskorg_classify,
            diskorg::diskorg_plan,
            diskorg::diskorg_summary,
            diskorg::diskorg_update,
            diskorg::diskorg_instruct,
            diskorg::diskorg_interview,
            diskorg::diskorg_answer,
            diskorg::diskorg_profile,
            diskorg::diskorg_forget_answers,
            diskorg::diskorg_apply,
            diskorg::diskorg_undo,
            diskorg::diskorg_pending,
            diskorg::diskorg_info,
            diskorg::diskorg_forget,
            diskorg::diskorg_empty_dirs,
            diskorg::diskorg_remove_empty,
            diskorg::diskorg_duplicates,
            dedupe::dedupe_scan,
            dedupe::dedupe_apply,
            menage::menage_scan,
            menage::menage_dir,
            menage::menage_lists,
            menage::menage_samples,
            menage::menage_photos,
            menage::menage_trash,
            menage::menage_kept,
            menage::menage_undo,
            menage::menage_empty,
            sauvegarde::sauvegarde_list,
            sauvegarde::sauvegarde_plan,
            sauvegarde::sauvegarde_run,
            sauvegarde::sauvegarde_stop,
            sauvegarde::sauvegarde_browse,
            sauvegarde::sauvegarde_failed,
            sauvegarde::sauvegarde_restore,
            load_settings,
            save_settings,
            ecran::ecran_ouvrir,
            ecran::ecran_fermer,
            ecran::ecran_image,
            ecran::ecran_lire,
            rapports::rapport_ajouter,
            rapports::rapport_ecran,
            rapports::rapport_arret_voulu,
            rapports::rapport_vivant,
            rapports::rapports_lire,
            rapports::rapports_envoyer,
            rapports::rapports_effacer
        ]))
        .build(tauri::generate_context!())
        .expect("impossible de démarrer Sixtine Studio 8")
        .run(|_, ev| {
            // On ne laisse pas gphoto2 tourner après la fermeture.
            if let tauri::RunEvent::Exit = ev {
                // D'abord : attendre la fin du shooting n'est ni un blocage ni un plantage.
                rapports::fin();
                // Rouvrir l'application (ou finir une mise à jour) sans attendre les dernières photos.
                *ALONE.lock().unwrap_or_else(|e| e.into_inner()) = None;
                tether::stop();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("s8-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn damaged_settings_come_back() {
        let d = dir("reglages");
        let p = d.join("reglages.json");
        assert_eq!(read_settings(&p), Value::Null);
        let v = |n: u32| serde_json::json!({ "delai": n });
        write_settings(&p, &v(1)).unwrap();
        write_settings(&p, &v(2)).unwrap();
        assert_eq!(read_settings(&p), v(2));
        // Coupure de courant : fichier vide. On retrouve la version d'avant…
        std::fs::write(&p, b"").unwrap();
        assert_eq!(read_settings(&p), v(1));
        // … et le fichier abîmé ne remplace pas la copie de secours.
        write_settings(&p, &v(3)).unwrap();
        assert_eq!(read_settings(&p.with_extension("json.bak")), v(1));
        assert_eq!(read_settings(&p), v(3));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Seule l'application à l'ancien nom est renommée, quel que soit le codage de l'accent.
    #[test]
    fn the_old_name_becomes_the_new_one() {
        let exe = |app: &str| PathBuf::from(format!("/Applications/{app}/Contents/MacOS/planche"));
        for old in ["Studio 8 S\u{e9}lection.app", "Studio 8 Se\u{301}lection.app"] {
            assert_eq!(new_name(&exe(old)).unwrap().1, PathBuf::from("/Applications/Sixtine Studio 8.app"));
        }
        assert!(new_name(&exe("Sixtine Studio 8.app")).is_none());
        assert!(new_name(Path::new("/home/x/planche")).is_none());
    }

    #[test]
    fn opened_once() {
        let d = dir("ouverture");
        let ms = std::time::Duration::from_millis;
        assert!(first_instance(&d, ms(0)));
        assert!(!first_instance(&d, ms(150)));
        assert!(show_file(&d).exists());
        // La première se ferme pendant l'attente (redémarrage d'une mise à jour) : la seconde prend la suite.
        let t = std::thread::spawn(move || {
            std::thread::sleep(ms(200));
            *ALONE.lock().unwrap() = None;
        });
        assert!(first_instance(&d, ms(5000)) && !show_file(&d).exists());
        t.join().unwrap();
        *ALONE.lock().unwrap() = None;
        let _ = std::fs::remove_dir_all(&d);
    }
}

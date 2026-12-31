//! Deuxième fenêtre, faite pour l'autre écran : elle montre en grand ce qu'on regarde dans la première (src/ecran2.ts).
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

const NOM: &str = "ecran2";
/// Dernière image dessinée par Looks ou par le montage (JPEG) : une seule, la plus récente.
static IMAGE: Mutex<Vec<u8>> = Mutex::new(Vec::new());

/// L'écran (x, y, largeur, hauteur) où n'est pas la fenêtre principale, dont voici le centre.
fn autre(ecrans: &[(i32, i32, u32, u32)], (cx, cy): (i32, i32)) -> Option<usize> {
    let dedans = |&(x, y, l, h): &(i32, i32, u32, u32)| cx >= x && cy >= y && cx < x + l as i32 && cy < y + h as i32;
    // Fenêtre posée à cheval ou hors des écrans connus : on ne devine pas.
    ecrans.iter().any(dedans).then(|| ecrans.iter().position(|e| !dedans(e))).flatten()
}

/// Ouvre la deuxième fenêtre, agrandie sur l'autre écran, sinon flottante. `si_autre` : seulement s'il y a un autre écran.
/// Asynchrone : sous Windows, une commande ordinaire qui ouvre une fenêtre bloque l'application.
#[tauri::command]
pub async fn ecran_ouvrir(app: AppHandle, si_autre: bool) -> Result<bool, String> {
    let s = |e: tauri::Error| e.to_string();
    if let Some(w) = app.get_webview_window(NOM) {
        let _ = w.unminimize();
        w.show().map_err(s)?;
        w.set_focus().map_err(s)?;
        return Ok(true);
    }
    let main = app.get_webview_window("main").ok_or("fenêtre principale introuvable")?;
    let ecrans: Vec<_> = main.available_monitors().map_err(s)?.iter().map(|m| (m.position().x, m.position().y, m.size().width, m.size().height)).collect();
    let (p, t) = (main.outer_position().map_err(s)?, main.outer_size().map_err(s)?);
    let la = autre(&ecrans, (p.x + t.width as i32 / 2, p.y + t.height as i32 / 2)).map(|i| ecrans[i]);
    if la.is_none() && si_autre {
        return Ok(false);
    }
    let w = WebviewWindowBuilder::new(&app, NOM, WebviewUrl::App("ecran2.html".into()))
        .title("Sixtine Studio 8 : deuxième écran")
        .inner_size(1000.0, 700.0)
        .min_inner_size(420.0, 300.0)
        .background_color(tauri::window::Color(24, 24, 26, 255))
        .visible(false)
        .build()
        .map_err(s)?;
    if let Some((x, y, ..)) = la {
        // Posée sur l'autre écran d'abord : c'est lui qu'elle remplit ensuite.
        w.set_position(PhysicalPosition::new(x + 40, y + 40)).map_err(s)?;
        w.maximize().map_err(s)?;
    }
    w.show().map_err(s)?;
    if la.is_some() {
        // Le clavier reste à la fenêtre principale, qu'on voit toujours.
        let _ = main.set_focus();
    }
    Ok(true)
}

#[tauri::command]
pub async fn ecran_fermer(app: AppHandle) {
    if let Some(w) = app.get_webview_window(NOM) {
        let _ = w.destroy();
    }
}

/// Image à montrer en direct (octets bruts). La fenêtre est prévenue, puis vient la lire.
#[tauri::command]
pub async fn ecran_image(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(b) = request.body() else { return Err("image vide".into()) };
    *IMAGE.lock().unwrap() = b.clone();
    app.emit_to(NOM, "ecran-2", serde_json::json!({ "image": true })).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ecran_lire() -> tauri::ipc::Response {
    tauri::ipc::Response::new(IMAGE.lock().unwrap().clone())
}

/// Fenêtre principale fermée : la deuxième part avec elle, sinon l'application resterait ouverte sans rien d'utile.
/// Deuxième fermée à la main : la principale le sait.
pub fn evenement(w: &tauri::Window, ev: &tauri::WindowEvent) {
    match (w.label(), ev) {
        ("main", tauri::WindowEvent::Destroyed) => {
            if let Some(w) = w.app_handle().get_webview_window(NOM) {
                let _ = w.destroy();
            }
        }
        (NOM, tauri::WindowEvent::CloseRequested { .. }) => {
            let _ = w.app_handle().emit_to("main", "ecran-1", serde_json::json!({ "ferme": true }));
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::autre;

    #[test]
    fn choisit_l_autre_ecran() {
        let deux = [(0, 0, 1920, 1080), (-2560, -200, 2560, 1440)];
        assert_eq!(autre(&deux, (900, 500)), Some(1));
        assert_eq!(autre(&deux, (-100, 0)), Some(0));
        assert_eq!(autre(&deux[..1], (900, 500)), None);
        assert_eq!(autre(&deux, (9000, 9000)), None);
        assert_eq!(autre(&[], (0, 0)), None);
    }
}

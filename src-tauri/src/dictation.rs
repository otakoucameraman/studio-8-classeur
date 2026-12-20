//! Dictée : on lance la reconnaissance vocale du système (très bonne en français,
//! gratuite, sans clé) dans le champ qui a le focus.
//! - macOS : la Dictée d'Apple (comme Fn Fn).
//! - Windows : la saisie vocale (comme Windows + H).

use tauri::AppHandle;

/// Renvoie false si le système n'a pas pu lancer la dictée.
#[cfg(target_os = "macos")]
pub fn start(app: &AppHandle) -> Result<bool, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        use objc2::runtime::{AnyClass, AnyObject, Bool};
        use objc2::{msg_send, sel};
        let ok = (|| unsafe {
            let cls = AnyClass::get(c"NSApplication")?;
            let ns_app: *mut AnyObject = msg_send![cls, sharedApplication];
            if ns_app.is_null() {
                return None;
            }
            let nil: *mut AnyObject = std::ptr::null_mut();
            // Comme le menu « Édition → Commencer la dictée » : l'action part vers le champ actif.
            let handled: Bool = msg_send![ns_app, sendAction: sel!(startDictation:), to: nil, from: nil];
            Some(handled.as_bool())
        })()
        .unwrap_or(false);
        let _ = tx.send(ok);
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(std::time::Duration::from_secs(3)).map_err(|e| e.to_string())
}

#[cfg(windows)]
pub fn start(_app: &AppHandle) -> Result<bool, String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_LWIN,
    };
    let key = |vk: VIRTUAL_KEY, up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, time: 0, dwExtraInfo: 0 },
        },
    };
    let h = VIRTUAL_KEY(b'H' as u16);
    let inputs = [key(VK_LWIN, false), key(h, false), key(h, true), key(VK_LWIN, true)];
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    Ok(sent as usize == inputs.len())
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn start(_app: &AppHandle) -> Result<bool, String> {
    Ok(false)
}

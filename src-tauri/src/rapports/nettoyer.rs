//! Enlève d'un texte tout ce qui parle des clients : chemins, noms de fichiers, de dossiers, de disques et de
//! personnes, adresses, numéros, clés. Dans le doute, le mot part : ces textes peuvent finir sur un dépôt public.

use std::collections::HashSet;
use std::sync::OnceLock;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

const MAX: usize = 1500;
const MARQUES: [&str; 7] = ["[nom]", "[chemin]", "[fichier]", "[adresse]", "[e-mail]", "[numéro]", "[code]"];
const EXT: &str = " jpg jpeg png gif webp heic heif bmp tif tiff psd psb nef nrw cr2 cr3 crw arw raf orf rw2 dng pef srw raw mp4 m4v mov avi mkv mts mxf braw r3d crm wav mp3 aac m4a aif aiff flac xmp cos cosessiondb cocatalogdb cube dctl pdf zip rar 7z dmg exe doc docx xls xlsx csv txt rtf pages numbers html htm json log bak tmp part db lrcat drp ";
/// Mots après lesquels commence un nom de fichier : « impossible de lire awa koné 01.jpg ».
const AVANT: &str = " lire ouvrir copier ecrire supprimer deplacer renommer enregistrer effacer charger fichier fichiers photo photos video videos image dossier file open read write erreur impossible ";

/// Après eux vient un nom, même tapé sans majuscule : « chez awa koné », « dossier de awa et kofi ».
const ANNONCE: &str = " chez dossier client cliente modele mariage seance shooting album galerie projet disque ";
/// Ces petits mots ne l'arrêtent pas.
const LIENS: &str = " de du des d la le les l et ";
/// Avant un mot entre apostrophes qui vient du code : « (reading 'path') ».
const CODE: [&str; 9] = ["reading", "setting", "execute", "on", "property", "export", "named", "token", "evaluating"];

/// Ce que l'ordinateur sait déjà être privé : noms des disques, des projets, des personnes, clés des réglages.
#[derive(Default, Clone)]
pub struct Connus {
    pub mots: HashSet<String>,
    pub secrets: Vec<String>,
}

pub fn plat(s: &str) -> String {
    s.nfd().filter(|c| !is_combining_mark(*c)).flat_map(char::to_lowercase).collect()
}

/// Les mots de l'application (et des messages d'erreur courants), la même liste que le serveur.
fn vocabulaire() -> &'static HashSet<String> {
    static V: OnceLock<HashSet<String>> = OnceLock::new();
    V.get_or_init(|| serde_json::from_str::<Vec<String>>(include_str!("../../../cloud/rapports-mots.json")).unwrap_or_default().into_iter().collect())
}

impl Connus {
    /// Chaque mot d'un nom, sauf les mots ordinaires de l'application.
    pub fn ajouter(&mut self, nom: &str) {
        for m in plat(nom).split(|c: char| !c.is_alphanumeric()) {
            if m.chars().count() > 2 && !m.chars().all(|c| c.is_ascii_digit()) && !vocabulaire().contains(m) {
                self.mots.insert(m.to_string());
            }
        }
    }
}

pub fn nettoyer(texte: &str, connus: &Connus) -> String {
    let mut t: String = texte.nfc().take(6000).map(|c| if c.is_control() && c != '\n' { ' ' } else { c }).collect();
    for s in connus.secrets.iter().filter(|s| s.chars().count() > 3) {
        t = t.replace(s.as_str(), "[code]");
    }
    let t = t.lines().map(|l| ligne(l.trim(), connus)).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n");
    t.chars().take(MAX).collect()
}

fn ligne(l: &str, k: &Connus) -> String {
    // Entre guillemets, un nom : il part en entier. Un texte plus long (message repris dans un autre) est relu.
    if let Some((avant, reste, fin)) = ["«", "“", "\""].iter().filter_map(|o| l.find(o).map(|i| (i, *o))).min().map(|(i, o)| {
        (&l[..i], &l[i + o.len()..], match o { "«" => "»", "“" => "”", _ => "\"" })
    }) {
        let (dedans, suite) = reste.split_once(fin).unwrap_or((reste, ""));
        let mots = dedans.split_whitespace().count();
        let garde = if fin == "\"" && mots > 3 { ligne(dedans, k) } else if mots == 0 { String::new() } else { "[nom]".into() };
        let (o, f) = if fin == "\"" { ("\"", "\"") } else { ("« ", " »") };
        return format!("{}{o}{garde}{f}{}", ligne(avant, k), ligne(suite, k));
    }
    if let Some((i, j)) = entre_apostrophes(l) {
        let garde = l[..i].trim_end_matches(['\'', '‘', '’']).split_whitespace().last().is_some_and(|m| CODE.contains(&nu(m))) || l[i..j].split(|c: char| !c.is_alphanumeric()).all(|m| vocabulaire().contains(&plat(m)));
        return format!("{}{}{}", ligne(&l[..i], k), if garde { &l[i..j] } else { "[nom]" }, ligne(&l[j..], k));
    }
    // « : » et « → » séparent ; un nom de fichier Windows ne contient pas de deux-points.
    for s in [": ", " → ", " -> ", "(os error "] {
        if let Some((a, b)) = l.split_once(s) {
            return format!("{}{s}{}", ligne(a, k), ligne(b, k));
        }
    }
    morceau(l, k)
}

/// Début d'un chemin complet : D:\, \\serveur, file:/, /Volumes, ~/…
fn debut_chemin(s: &str) -> Option<usize> {
    let c: Vec<(usize, char)> = s.char_indices().collect();
    let at = |i: usize| c.get(i).map(|x| x.1);
    let slash = |x: Option<char>| matches!(x, Some('/' | '\\'));
    (0..c.len()).find(|&i| {
        let libre = i == 0 || !c[i - 1].1.is_alphanumeric();
        let x = c[i].1;
        if x == '\\' && at(i + 1) == Some('\\') || libre && x.is_ascii_alphabetic() && at(i + 1) == Some(':') && slash(at(i + 2)) {
            return true;
        }
        let la = &s[c[i].0..];
        if libre && ["file:", "asset:", "thumb:", "preview:", "full:", "media:"].iter().any(|p| la.get(..p.len()).is_some_and(|d| d.eq_ignore_ascii_case(p)) && la[p.len()..].starts_with('/')) {
            return true;
        }
        let avant = i == 0 || c[i - 1].1.is_whitespace() || "([{='’`,;~".contains(c[i - 1].1);
        x == '/' && avant && at(i + 1).is_some_and(|n| n.is_alphanumeric() || n == '.' || n == '_')
    }).map(|i| c[i].0).map(|i| if s[..i].ends_with('~') { i - 1 } else { i })
}

/// « CLIENTS/Awa/PHOTOS », « Clients › Awa » : on ne sait pas où le chemin commence, tout le morceau part.
fn relatif(s: &str) -> bool {
    s.contains(['\\', '›']) || s.split_whitespace().any(|t| {
        !t.contains("://") && t != "/" && t.contains('/') && !t.eq_ignore_ascii_case("et/ou") && !t.chars().all(|c| c.is_ascii_digit() || "/.,()".contains(c))
    })
}

/// Ce qui est entre deux apostrophes droites : celle de « l'album » suit une lettre et n'ouvre rien.
fn entre_apostrophes(l: &str) -> Option<(usize, usize)> {
    let signe = |c: char| "'‘’".contains(c);
    let c: Vec<(usize, char)> = l.char_indices().collect();
    let lettre = |i: usize| c.get(i).is_some_and(|x| x.1.is_alphanumeric());
    let i = (0..c.len()).find(|&i| signe(c[i].1) && (i == 0 || !lettre(i - 1)) && lettre(i + 1))?;
    let j = (i + 2..c.len()).find(|&j| signe(c[j].1) && !lettre(j + 1))?;
    Some((c[i + 1].0, c[j].0))
}

fn morceau(s: &str, k: &Connus) -> String {
    let fin = if s.ends_with(' ') { " " } else { "" };
    if let Some(i) = debut_chemin(s) {
        return format!("{}[chemin]{fin}", mots(&s[..i], k));
    }
    if relatif(s) {
        return format!("[chemin]{fin}");
    }
    mots(s, k)
}

fn nu(t: &str) -> &str {
    t.trim_matches(|c: char| !c.is_alphanumeric())
}

fn est_fichier(t: &str) -> bool {
    plat(t).split('.').skip(1).any(|e| {
        let e: String = e.chars().take_while(|c| c.is_alphanumeric()).collect();
        !e.is_empty() && EXT.contains(&format!(" {e} "))
    })
}

fn mots(s: &str, k: &Connus) -> String {
    let mut out: Vec<String> = Vec::new();
    // Juste après « clé », « mot de passe »… : la valeur part, même courte.
    let mut cle = false;
    for t in s.split(' ') {
        if est_fichier(t) && !t.contains("://") {
            while out.last().is_some_and(|m| !AVANT.contains(&format!(" {} ", plat(nu(m)))) && !MARQUES.contains(&m.as_str()) && !m.ends_with(',')) {
                out.pop();
            }
            out.push("[fichier]".into());
            cle = false;
            continue;
        }
        let n = nu(t);
        let marque = MARQUES.iter().any(|m| t.contains(m));
        let secret = |v: &str| v.chars().count() > 3 && (v.chars().any(|c| c.is_ascii_digit()) || v.len() > 12);
        let (nom, valeur) = t.split_once(['=', ':']).unwrap_or((t, ""));
        let mot_cle = ["token", "key", "cle", "pin", "password", "passe", "secret", "bearer", "authorization", "code", "jeton"].contains(&plat(nu(nom)).as_str());
        let r = if marque {
            t.to_string()
        } else if t.contains('@') && t.contains('.') {
            "[e-mail]".into()
        } else if t.contains("://") || domaine(n) {
            "[adresse]".into()
        } else if t.as_bytes().windows(3).any(|w| w[0] == b'%' && w[1].is_ascii_hexdigit() && w[2].is_ascii_hexdigit()) {
            "[chemin]".into()
        } else if cle && secret(n) || mot_cle && secret(nu(valeur)) || code(n) {
            "[code]".into()
        } else {
            t.to_string()
        };
        // « clé = abc » : les signes entre les deux ne comptent pas.
        cle = mot_cle || cle && n.is_empty();
        out.push(r);
    }
    noms(&numeros(&out.join(" ")), k)
}

fn domaine(n: &str) -> bool {
    let hote = n.split(['/', '?', ':']).next().unwrap_or("").to_ascii_lowercase();
    let p: Vec<&str> = hote.split('.').collect();
    p.len() > 1 && (p[0] == "www" || ["com", "net", "org", "dev", "io", "fr", "ci", "app", "co", "me", "ai", "page", "link"].contains(&p[p.len() - 1]))
        && p.iter().all(|x| !x.is_empty() && x.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
}

/// Une suite sans sens faite de lettres et de chiffres : clé, jeton, code d'album.
fn code(n: &str) -> bool {
    n.starts_with("sk-") || n.len() > 11 && n.chars().all(|c| c.is_ascii_alphanumeric() || "-_.+/=~".contains(c)) && n.chars().any(|c| c.is_ascii_digit()) && n.chars().any(|c| c.is_ascii_alphabetic())
}

/// Huit chiffres ou plus, même séparés par des espaces, des points ou des tirets ; et les adresses IP.
fn numeros(s: &str) -> String {
    let c: Vec<char> = s.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        let libre = i == 0 || !c[i - 1].is_alphanumeric();
        if libre && (c[i].is_ascii_digit() || c[i] == '+' || c[i] == '(') {
            let mut j = i;
            while j < c.len() && (c[j].is_ascii_digit() || " .-+()\u{a0}\u{202f}".contains(c[j])) {
                j += 1;
            }
            while j > i && !c[j - 1].is_ascii_digit() {
                j -= 1;
            }
            let m = &c[i..j];
            let chiffres = m.iter().filter(|x| x.is_ascii_digit()).count();
            let ip = m.iter().filter(|x| **x == '.').count() == 3 && !m.contains(&' ');
            if chiffres > 7 || ip {
                out.push_str("[numéro]");
                i = j;
                continue;
            }
        }
        out.push(c[i]);
        i += 1;
    }
    out
}

/// Un mot connu comme privé, ou qui commence par une majuscule sans faire partie du vocabulaire de l'application.
fn noms(s: &str, k: &Connus) -> String {
    let mut out = String::new();
    let mut reste = s;
    let mut annonce = false;
    while let Some(c) = reste.chars().next() {
        if let Some(m) = MARQUES.iter().find(|m| reste.starts_with(**m)) {
            out.push_str(m);
            reste = &reste[m.len()..];
            continue;
        }
        let n: usize = reste.chars().take_while(|c| c.is_alphanumeric() || *c == '_' || is_combining_mark(*c)).map(char::len_utf8).sum();
        if n == 0 {
            annonce &= " '’-".contains(c);
            out.push(c);
            reste = &reste[c.len_utf8()..];
            continue;
        }
        let (mot, suite) = reste.split_at(n);
        let p = plat(mot);
        let connu = p.split('_').any(|x| k.mots.contains(x));
        let majuscule = mot.chars().any(char::is_uppercase) && c.is_uppercase() && mot.chars().count() > 1 && !vocabulaire().contains(&p) && !mot.starts_with("ERR_");
        let numerote = mot.chars().any(char::is_alphabetic) && mot.chars().rev().take_while(char::is_ascii_digit).count() > 2;
        let colle = p.trim_matches('_').contains('_') && mot.chars().any(char::is_lowercase) && p.split('_').any(|x| x.len() > 1 && !vocabulaire().contains(x) && x.chars().any(char::is_alphabetic));
        let lien = LIENS.contains(&format!(" {p} "));
        let suit = annonce && !lien && !vocabulaire().contains(&p) && p.chars().count() > 1 && p.chars().any(char::is_alphabetic);
        annonce = annonce && (lien || suit) || ANNONCE.contains(&format!(" {p} "));
        out.push_str(if connu || majuscule || numerote || colle || suit { "[nom]" } else { mot });
        reste = suite;
    }
    for colle in ["[nom] [nom]", "[nom]-[nom]", "[nom]'[nom]", "[nom]’[nom]"] {
        while out.contains(colle) {
            out = out.replace(colle, "[nom]");
        }
    }
    out
}

/// La pile d'appels, réduite à « fonction (fichier du programme:ligne:colonne) ». Toute autre ligne est jetée :
/// c'est là que les navigateurs recopient le message.
pub fn pile(texte: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    // Fonction de Rust lui-même, sautée : son endroit, écrit à la ligne suivante, l'est aussi.
    let mut saute = false;
    for l in texte.lines().map(str::trim) {
        // Rust écrit l'endroit sous la fonction.
        if let Some(lieu) = l.strip_prefix("at ").filter(|x| !x.contains(" (")).and_then(lieu) {
            match out.last_mut().filter(|d| d.ends_with(" (?)")) {
                Some(d) => *d = d.replace(" (?)", &format!(" ({lieu})")),
                None if !saute => out.push(format!("- ({lieu})")),
                None => {}
            }
            saute = false;
            continue;
        }
        let (nom, ou) = if let Some((n, f)) = l.strip_suffix(" (?)").and_then(|x| x.split_once(": ").filter(|(i, _)| i.parse::<u32>().is_ok()).map(|x| x.1).or(Some(x))).map(|n| (n, "?".to_string())) {
            (n, f)
        } else if let Some((n, f)) = l.strip_suffix(')').and_then(|x| x.rsplit_once(" (")).and_then(|(n, f)| lieu(f).map(|f| (n, f))) {
            (n.strip_prefix("at ").unwrap_or(n), f)
        } else if let Some((n, f)) = l.split_once('@').and_then(|(n, f)| lieu(f).map(|f| (n, f))) {
            (n, f)
        } else if let Some((_, n)) = l.split_once(": ").filter(|(i, n)| i.parse::<u32>().is_ok() && !n.is_empty()) {
            (n, "?".into())
        } else {
            continue;
        };
        saute = ["<unknown>", "test::", "std::", "core::", "<core::", "<std::", "alloc::", "<alloc::", "rust_begin", "__rust", "planche_lib::rapports", "<planche_lib::rapports"].iter().any(|p| nom.starts_with(p));
        if saute {
            continue;
        }
        let nom: String = nom.chars().filter(|c| c.is_ascii_alphanumeric() || "_$.<>:{}#-".contains(*c)).take(120).collect();
        out.push(format!("{} ({ou})", if nom.is_empty() { "-" } else { &nom }));
        if out.len() > 24 {
            break;
        }
    }
    out.join("\n")
}

/// Fichier du programme, jamais un fichier de l'ordinateur : « src/diskorg.rs:12:3 », « main-abc.js:1:200 ».
pub fn lieu(s: &str) -> Option<String> {
    let s = s.trim().replace('\\', "/");
    let mut p = s.rsplitn(3, ':');
    let (col, lig, f) = (p.next()?.parse::<u32>().ok()?, p.next()?.parse::<u32>().ok()?, p.next()?);
    let f = match (f.split_once("/registry/src/"), f.split_once("/library/")) {
        (Some((_, x)), _) => x.split_once('/')?.1,
        (_, Some((_, x))) if f.contains("rustc") => x,
        _ if !f.starts_with('/') && !f.contains(':') && f.contains("src/") => f,
        _ => f.rsplit('/').next()?,
    };
    let f = f.split(['?', '#']).next()?;
    let bon = [".rs", ".js", ".ts", ".mjs", "index.html"].iter().any(|e| f.ends_with(e)) && f.len() < 120 && f.chars().all(|c| c.is_ascii_alphanumeric() || "_./-".contains(c));
    bon.then(|| format!("{f}:{lig}:{col}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connus() -> Connus {
        let mut k = Connus { secrets: vec!["motdepasse".into()], ..Default::default() };
        for n in ["Monsieur Kobayashi", "Fatou Koné", "plage des cocotiers", "PHOTOS", "CLIENTS"] {
            k.ajouter(n);
        }
        k
    }

    fn net(s: &str) -> String {
        let k = connus();
        let un = nettoyer(s, &k);
        // Relu avant l'envoi : rien ne doit bouger.
        assert_eq!(nettoyer(&un, &k), un, "deuxième passage");
        un
    }

    #[test]
    fn chemins_windows_et_mac() {
        for (sale, propre) in [
            (r"impossible de copier D:\CLIENTS\Awa Koné\PHOTOS\Shooting 1\été à la plage.NEF : accès refusé (os error 5)", "impossible de copier [chemin] : accès refusé (os error 5)"),
            (r"D:\a.jpg", "[chemin]"),
            (r"\\NAS-Studio\Mariages\Élodie et Jean: réseau coupé", "[chemin]: réseau coupé"),
            (r"\\?\E:\MARIAGES\Zoé", "[chemin]"),
            ("lecture de e:/clients/zoé bamba/x.mov: fichier tronqué", "lecture de [chemin]: fichier tronqué"),
            ("No such file or directory: /Volumes/Monsieur Kobayashi/CLIENTS/Zoé Bamba/IMG 1.CR3", "No such file or directory: [chemin]"),
            ("/Users/zoe bamba/Pictures/Été 2026", "[chemin]"),
            ("dans ~/Documents/zoé: rien", "dans [chemin]: rien"),
            ("file:///Users/zoe/Mon%20dossier/a b.jpg introuvable", "[chemin]"),
            ("file:///C:/Users/Zoé Bamba/a.jpg", "[chemin]"),
            ("thumb://localhost/%2FVolumes%2FZo%C3%A9", "[chemin]"),
            (r"copie de CLIENTS\zoé bamba\PHOTOS", "[chemin]"),
            ("CLIENTS/zoé bamba/PHOTOS manque", "[chemin]"),
            ("Clients › zoé › Photos", "[chemin]"),
            (r"D:\zoé → E:\zoé", "[chemin] → [chemin]"),
        ] {
            assert_eq!(net(sale), propre, "{sale}");
        }
        // Le Mac écrit les accents en deux signes.
        assert!(!net("dossier de Fatou Kone\u{301} introuvable").contains("Kon"));
    }

    #[test]
    fn noms_de_fichiers_et_de_personnes() {
        for (sale, propre) in [
            ("impossible de lire mariage zoé bamba 01.jpg", "impossible de lire [fichier]"),
            ("Zoé_0001.NEF : fichier illisible", "[fichier] : fichier illisible"),
            ("DSC_0001.NEF, awa.cr3", "[fichier] [fichier]"),
            ("« zoé bamba » existe déjà", "« [nom] » existe déjà"),
            ("« zoé bamba", "« [nom] »"),
            (r#"Os { code: 2, kind: NotFound, message: "No such file or directory" }"#, r#"Os { code: 2, kind: NotFound, message: "No such file or directory" }"#),
            (r#"unknown field "zoé""#, r#"unknown field "[nom]""#),
            ("Le disque KOBAYASHI ne répond plus", "Le disque [nom] ne répond plus"),
            ("le disque kobayashi ne répond plus", "le disque [nom] ne répond plus"),
            ("shooting fatou à refaire", "shooting [nom] à refaire"),
            ("La séance de Marie-Élise N'Guessan manque", "La séance de [nom] N'[nom] manque"),
            ("zoé_0042 manque", "[nom] manque"),
            // Tapés sans majuscule, et inconnus de l'ordinateur.
            ("Rangé chez awa bamba : 12 photos, 1 échec", "Rangé chez [nom] : 12 photos, 1 échec"),
            ("dossier de awa et kofi introuvable", "dossier de [nom] et [nom] introuvable"),
            ("le dossier introuvable", "le dossier introuvable"),
            ("mariage_awa_et_kofi manque", "[nom] manque"),
            ("l'album de 'awa bamba' manque", "l'album de '[nom]' manque"),
            ("'awa d'abidjan' manque", "'[nom]' manque"),
        ] {
            assert_eq!(net(sale), propre, "{sale}");
        }
    }

    #[test]
    fn adresses_numeros_et_cles() {
        for (sale, propre) in [
            ("écrire à zoe.bamba@exemple.ci vite", "écrire à [e-mail] vite"),
            ("appeler le +225 07 08 09 10 11 demain", "appeler le [numéro] demain"),
            ("numéro 07.08.09.10.11", "numéro [numéro]"),
            ("error sending request for url (https://studio.exemple.workers.dev/a/Ab3dEf6hIj?p=1234)", "error sending request for url [adresse]"),
            ("voir www.exemple.com", "voir [adresse]"),
            ("serveur 192.168.1.20 muet", "serveur [numéro] muet"),
            ("clé sk-ant-api03-abcDEF_123 refusée", "clé [code] refusée"),
            ("pin=4821 refusé", "[code] refusé"),
            ("code : 4821", "code : 4821"),
            ("Authorization: Bearer abcd1234", "[nom]: Bearer [code]"),
            ("jeton abcdefghij1234567890 expiré", "jeton [code] expiré"),
            ("la clé motdepasse est refusée", "la clé [code] est refusée"),
            ("erreur 500 du serveur", "erreur 500 du serveur"),
        ] {
            assert_eq!(net(sale), propre, "{sale}");
        }
    }

    #[test]
    fn les_messages_utiles_restent() {
        for m in ["TypeError: Cannot read properties of undefined (reading 'path')", "NotFoundError: Failed to execute 'removeChild' on 'Node'", "called `Option::unwrap()` on a `None` value", "index out of bounds: the len is 3 but the index is 7", "Analyse interrompue, réessayez"] {
            assert_eq!(net(m), m);
        }
        assert_eq!(net(""), "");
        // Jamais plus long que prévu, jamais de plantage sur un texte étrange.
        assert!(net(&"é«\"\\/:@%".repeat(5000)).chars().count() <= MAX);
        for s in ["«", "\"", ":", "/", "\\", "%", "~/", "+", "(", "\u{301}", "🦀/🦀", "«»", "\"\"", "@.", "=", "a:", "(os error "] {
            net(s);
        }
    }

    #[test]
    fn pile_sans_rien_de_prive() {
        let p = pile("Error: Zoé Bamba introuvable\n    at Browser.open (http://tauri.localhost/assets/main-Bx1.js:12:345)\n    at async http://tauri.localhost/assets/main-Bx1.js:1:9\nouvre@tauri://localhost/assets/main-Bx1.js:3:4\n@file:///Users/zoe/secret.jpg:1:2\n  5: planche_lib::diskorg::apply\n             at /Users/runner/work/x/x/src-tauri/src/diskorg.rs:10:2\n  6: core::ops::call\n             at /rustc/abc/library/core/src/ops.rs:1:2\n  7: planche_lib::menage::scan\n");
        assert_eq!(p, "Browser.open (main-Bx1.js:12:345)\n- (main-Bx1.js:1:9)\nouvre (main-Bx1.js:3:4)\nplanche_lib::diskorg::apply (diskorg.rs:10:2)\nplanche_lib::menage::scan (?)");
        assert_eq!(pile(&p), p);
        assert_eq!(lieu("src/diskorg.rs:3:4").unwrap(), "src/diskorg.rs:3:4");
        assert_eq!(lieu(r"C:\Users\runneradmin\.cargo\registry\src\index.crates.io-1\rawler-0.8.0\src\nef.rs:3:4").unwrap(), "rawler-0.8.0/src/nef.rs:3:4");
    }
}

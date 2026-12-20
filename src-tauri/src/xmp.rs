//! Étoiles et couleurs dans des fichiers XMP « à côté » (DSC_0001.xmp),
//! le format lu par Lightroom, Bridge et Capture One.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub fn sidecar(path: &Path) -> PathBuf {
    path.with_extension("xmp")
}

#[derive(Debug, Default, PartialEq)]
pub struct Meta {
    pub rating: i8,
    pub label: Option<String>,
}

/// Les cinq couleurs, avec les noms écrits dans le XMP (ceux de Lightroom).
pub const COLORS: [(&str, &str); 5] = [
    ("red", "Red"),
    ("yellow", "Yellow"),
    ("green", "Green"),
    ("blue", "Blue"),
    ("purple", "Purple"),
];

/// Traduit un libellé XMP (Lightroom, Bridge, Capture One, français) en couleur.
pub fn normalize_label(l: &str) -> Option<String> {
    let l = l.trim().to_lowercase();
    let c = match l.as_str() {
        "red" | "rouge" | "select" | "sélection" | "selection" => "red",
        "yellow" | "jaune" | "second" | "seconde" => "yellow",
        "green" | "vert" | "approved" | "approuvé" | "approuve" => "green",
        "blue" | "bleu" | "review" | "révision" | "revision" => "blue",
        "purple" | "violet" | "to do" | "à faire" | "a faire" => "purple",
        _ => return None,
    };
    Some(c.to_string())
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn find_val(s: &str, name: &str) -> Option<String> {
    if let Some(i) = s.find(&format!("{name}=")) {
        let rest = &s[i + name.len() + 1..];
        let q = rest.chars().next()?;
        if q == '"' || q == '\'' {
            let r = &rest[1..];
            let e = r.find(q)?;
            return Some(unescape(&r[..e]));
        }
    }
    let open = format!("<{name}>");
    if let Some(i) = s.find(&open) {
        let r = &s[i + open.len()..];
        let e = r.find(&format!("</{name}>"))?;
        return Some(unescape(r[..e].trim()));
    }
    None
}

pub fn parse(s: &str) -> Meta {
    Meta {
        rating: find_val(s, "xmp:Rating")
            .and_then(|v| v.trim().parse::<f32>().ok())
            .map(|v| v.round().clamp(-1.0, 5.0) as i8)
            .unwrap_or(0),
        label: find_val(s, "xmp:Label").and_then(|l| normalize_label(&l)),
    }
}

pub fn read(path: &Path) -> Meta {
    fs::read_to_string(sidecar(path))
        .map(|s| parse(&s))
        .unwrap_or_default()
}

const TEMPLATE: &str = "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>
<x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"Studio 8 Sélection\">
 <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">
  <rdf:Description rdf:about=\"\"
    xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\">
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end=\"w\"?>
";

/// Remplace, ajoute ou retire une propriété simple, en touchant le moins possible au fichier.
fn set_prop(s: &str, name: &str, value: Option<&str>) -> String {
    // Forme attribut : name="..."
    for q in ['"', '\''] {
        let pat = format!("{name}={q}");
        if let Some(i) = s.find(&pat) {
            let vstart = i + pat.len();
            if let Some(len) = s[vstart..].find(q) {
                let vend = vstart + len + 1;
                return match value {
                    Some(v) => format!("{}{}{}{}", &s[..vstart], v, q, &s[vend..]),
                    None => {
                        let start = s[..i].trim_end().len();
                        format!("{}{}", &s[..start], &s[vend..])
                    }
                };
            }
        }
    }
    // Forme élément : <name>...</name>
    let open = format!("<{name}>");
    let close = format!("</{name}>");
    if let (Some(a), Some(b)) = (s.find(&open), s.find(&close)) {
        if b > a {
            let end = b + close.len();
            return match value {
                Some(v) => format!("{}{open}{v}{close}{}", &s[..a], &s[end..]),
                None => {
                    let start = s[..a].trim_end().len();
                    format!("{}{}", &s[..start], &s[end..])
                }
            };
        }
    }
    let Some(v) = value else { return s.to_string() };
    let tag = "<rdf:Description";
    let Some(i) = s.find(tag) else { return s.to_string() };
    let at = i + tag.len();
    let mut ins = String::new();
    if !s.contains("xmlns:xmp=") {
        ins.push_str(" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\"");
    }
    ins.push_str(&format!(" {name}=\"{v}\""));
    format!("{}{}{}", &s[..at], ins, &s[at..])
}

/// Met à jour le XMP. `label` : None = inchangé, Some(None) = retirer, Some(Some(c)) = couleur.
pub fn update(path: &Path, rating: Option<i8>, label: Option<Option<&str>>) -> io::Result<Meta> {
    // Une seule écriture XMP à la fois : deux notes tapées vite ne s'écrasent pas.
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let sc = sidecar(path);
    // Fichier absent : on part du modèle. Illisible : on n'y touche surtout pas
    // (il peut contenir les réglages Lightroom / Capture One).
    let mut s = match fs::read(&sc) {
        Ok(b) => String::from_utf8(b).map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "XMP illisible (encodage)"))?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e),
    };
    if !s.contains("<rdf:Description") {
        s = TEMPLATE.to_string();
    }
    if let Some(r) = rating {
        s = set_prop(&s, "xmp:Rating", Some(&r.clamp(-1, 5).to_string()));
    }
    if let Some(l) = label {
        let name = l.and_then(|c| COLORS.iter().find(|(k, _)| *k == c).map(|(_, n)| *n));
        s = set_prop(&s, "xmp:Label", name);
    }
    let tmp = sc.with_extension("xmp.tmp");
    fs::write(&tmp, &s)?;
    fs::rename(&tmp, &sc)?;
    Ok(parse(&s))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_attribute_and_element_forms() {
        let a = r#"<rdf:Description xmp:Rating="4" xmp:Label="Approved"/>"#;
        assert_eq!(parse(a), Meta { rating: 4, label: Some("green".into()) });
        let b = "<rdf:Description><xmp:Rating>-1</xmp:Rating><xmp:Label>Rouge</xmp:Label></rdf:Description>";
        assert_eq!(parse(b), Meta { rating: -1, label: Some("red".into()) });
    }

    #[test]
    fn update_keeps_other_content() {
        let dir = std::env::temp_dir().join("planche_xmp_test");
        std::fs::create_dir_all(&dir).unwrap();
        let img = dir.join("DSC_0001.NEF");
        let sc = sidecar(&img);
        let lr = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Exposure2012="+0.50"></rdf:Description></rdf:RDF></x:xmpmeta>"#;
        std::fs::write(&sc, lr).unwrap();
        let m = update(&img, Some(3), Some(Some("blue"))).unwrap();
        assert_eq!(m, Meta { rating: 3, label: Some("blue".into()) });
        let s = std::fs::read_to_string(&sc).unwrap();
        assert!(s.contains("crs:Exposure2012=\"+0.50\""));
        assert!(s.contains("xmlns:xmp="));
        let m = update(&img, Some(5), Some(None)).unwrap();
        assert_eq!(m, Meta { rating: 5, label: None });
        assert!(!std::fs::read_to_string(&sc).unwrap().contains("xmp:Label"));
        // Nouveau fichier
        let img2 = dir.join("NEW.ARW");
        let _ = std::fs::remove_file(sidecar(&img2));
        assert_eq!(update(&img2, None, Some(Some("red"))).unwrap().label.as_deref(), Some("red"));
        assert_eq!(read(&img2).label.as_deref(), Some("red"));
    }
}

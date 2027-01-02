//! Étoiles et couleurs dans des fichiers XMP « à côté » (DSC_0001.xmp),
//! le format lu par Lightroom, Bridge et Capture One.

use serde::{Deserialize, Serialize};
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
    pub keywords: Vec<String>,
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

/// Décode les entités XML : &lt; &gt; &quot; &apos; &amp; et les numériques (&#xA; &#233;).
fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let semi = rest.bytes().take(12).position(|c| c == b';');
        let ent = semi.map(|e| &rest[1..e]);
        let ch = match ent {
            Some("lt") => Some('<'),
            Some("gt") => Some('>'),
            Some("quot") => Some('"'),
            Some("apos") => Some('\''),
            Some("amp") => Some('&'),
            Some(e) if e.starts_with("#x") || e.starts_with("#X") => u32::from_str_radix(&e[2..], 16).ok().and_then(char::from_u32),
            Some(e) if e.starts_with('#') => e[1..].parse::<u32>().ok().and_then(char::from_u32),
            _ => None,
        };
        match (ch, semi) {
            (Some(c), Some(e)) => {
                out.push(c);
                rest = &rest[e + 1..];
            }
            _ => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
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
        keywords: clean_keywords(list_val(s, "dc:subject")),
    }
}

pub fn read(path: &Path) -> Meta {
    fs::read_to_string(sidecar(path))
        .map(|s| parse(&s))
        .unwrap_or_default()
}

/// Le XMP, complété par ce que Capture One a noté. Le geste le plus récent l'emporte ; une photo sans
/// note dans Capture One n'efface jamais celle du XMP.
pub fn read_with(path: &Path, c1: &crate::captureone::Mark) -> Meta {
    let sc = sidecar(path);
    let s = fs::read_to_string(&sc).unwrap_or_default();
    let mut m = parse(&s);
    if c1.rating == 0 && c1.label.is_none() {
        return m;
    }
    let newer = c1.at > crate::scan::ms(fs::metadata(&sc).and_then(|x| x.modified()));
    if c1.rating > 0 && (newer || find_val(&s, "xmp:Rating").is_none()) {
        m.rating = c1.rating;
    }
    if c1.label.is_some() && (newer || find_val(&s, "xmp:Label").is_none()) {
        m.label = c1.label.clone();
    }
    m
}

const TEMPLATE: &str = "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>
<x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"Sixtine Studio 8\">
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

/// Une seule écriture XMP à la fois : deux notes tapées vite ne s'écrasent pas.
static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Lit le XMP (ou part du modèle), applique `f`, puis réécrit le fichier d'un coup
/// (.tmp puis renommage). Renvoie le nouveau texte.
fn edit(path: &Path, f: impl FnOnce(String) -> String) -> io::Result<String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let sc = sidecar(path);
    // Fichier absent : on part du modèle. Illisible : on n'y touche surtout pas
    // (il peut contenir les réglages Lightroom / Capture One).
    let old = match fs::read(&sc) {
        Ok(b) => String::from_utf8(b).map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "XMP illisible (encodage)"))?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e),
    };
    let base = if old.contains("<rdf:Description") { old.clone() } else { TEMPLATE.to_string() };
    let s = f(base);
    if s != old {
        let tmp = sc.with_extension("xmp.tmp");
        fs::write(&tmp, &s).and_then(|_| crate::corbeille::patient(&tmp, &sc)).inspect_err(|_| { let _ = fs::remove_file(&tmp); })?;
    }
    Ok(s)
}

/// Met à jour le XMP. `label` : None = inchangé, Some(None) = retirer, Some(Some(c)) = couleur.
pub fn update(path: &Path, rating: Option<i8>, label: Option<Option<&str>>) -> io::Result<Meta> {
    let s = edit(path, |mut s| {
        if let Some(r) = rating {
            s = set_prop(&s, "xmp:Rating", Some(&r.clamp(-1, 5).to_string()));
        }
        if let Some(l) = label {
            let name = l.and_then(|c| COLORS.iter().find(|(k, _)| *k == c).map(|(_, n)| *n));
            // Couleur retirée ici mais encore dans Capture One : on note « aucune », sinon elle reviendrait.
            let none = (name.is_none() && crate::captureone::mark_of(path).label.is_some()).then_some("");
            s = set_prop(&s, "xmp:Label", name.or(none));
        }
        s
    })?;
    Ok(parse(&s))
}

// ---------- IPTC : titre, légende, auteur, copyright, lieu, mots-clés ----------

#[derive(Serialize, Deserialize, Default, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Iptc {
    pub title: String,
    pub description: String,
    pub creator: String,
    pub rights: String,
    pub city: String,
    pub country: String,
    pub keywords: Vec<String>,
}

/// Changements à écrire. None = inchangé, Some("") = retirer.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct IptcPatch {
    pub title: Option<String>,
    pub description: Option<String>,
    pub creator: Option<String>,
    pub rights: Option<String>,
    pub city: Option<String>,
    pub country: Option<String>,
    pub keywords_add: Vec<String>,
    pub keywords_remove: Vec<String>,
}

const NS_DC: &str = "http://purl.org/dc/elements/1.1/";
const NS_PS: &str = "http://ns.adobe.com/photoshop/1.0/";

fn esc(v: &str) -> String {
    v.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// Position du `>` qui ferme la balise ouverte en `start` (les guillemets sont respectés).
fn tag_end(s: &str, start: usize) -> Option<usize> {
    let mut q = 0u8;
    for (i, &c) in s.as_bytes()[start..].iter().enumerate() {
        match c {
            b'"' | b'\'' if q == 0 => q = c,
            c2 if c2 == q => q = 0,
            b'>' if q == 0 => return Some(start + i),
            _ => {}
        }
    }
    None
}

/// Élément `<name ...>...</name>` (ou `<name/>`) à partir de `from` :
/// (début, début du contenu, fin du contenu, fin).
fn find_elem(s: &str, name: &str, from: usize) -> Option<(usize, usize, usize, usize)> {
    let open = format!("<{name}");
    let close = format!("</{name}>");
    let mut at = from;
    while let Some(i) = s[at..].find(&open) {
        let start = at + i;
        let next = s.as_bytes().get(start + open.len()).copied().unwrap_or(b' ');
        if matches!(next, b'>' | b'/' | b' ' | b'\t' | b'\n' | b'\r') {
            let gt = tag_end(s, start)?;
            if s.as_bytes()[gt - 1] == b'/' {
                return Some((start, gt + 1, gt + 1, gt + 1));
            }
            let c = s[gt + 1..].find(&close)?;
            return Some((start, gt + 1, gt + 1 + c, gt + 1 + c + close.len()));
        }
        at = start + open.len();
    }
    None
}

/// Attribut ` name="..."` : (début, y compris l'espace avant, fin, valeur).
fn find_attr(s: &str, name: &str) -> Option<(usize, usize, String)> {
    let mut at = 0;
    while let Some(i) = s[at..].find(&format!("{name}=")) {
        let p = at + i;
        at = p + name.len() + 1;
        if p == 0 || !s.as_bytes()[p - 1].is_ascii_whitespace() {
            continue;
        }
        let q = *s.as_bytes().get(at)?;
        if q != b'"' && q != b'\'' {
            continue;
        }
        let len = s[at + 1..].find(q as char)?;
        let ws = s[..p].trim_end().len();
        return Some((ws, at + 1 + len + 1, unescape(&s[at + 1..at + 1 + len])));
    }
    None
}

/// Les valeurs `rdf:li` d'une propriété (Bag, Seq ou Alt), ou sa valeur simple.
/// Pour un Alt, la langue x-default passe en premier.
fn list_val(s: &str, name: &str) -> Vec<String> {
    if let Some((_, a, b, _)) = find_elem(s, name, 0) {
        let inner = &s[a..b];
        let mut out = Vec::new();
        let mut at = 0;
        while let Some((st, ia, ib, end)) = find_elem(inner, "rdf:li", at) {
            let v = unescape(inner[ia..ib].trim());
            if inner[st..ia].contains("x-default") {
                out.insert(0, v);
            } else {
                out.push(v);
            }
            at = end.max(st + 1);
        }
        if out.is_empty() && !inner.contains('<') && !inner.trim().is_empty() {
            out.push(unescape(inner.trim()));
        }
        return out;
    }
    find_attr(s, name).map(|(_, _, v)| vec![v]).unwrap_or_default()
}

fn first_val(s: &str, name: &str) -> String {
    list_val(s, name).into_iter().next().unwrap_or_default()
}

/// Sans doublon (casse ignorée), ordre conservé, vides retirés.
fn clean_keywords(v: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for k in v {
        let k = k.trim();
        if !k.is_empty() && !out.iter().any(|o| o.to_lowercase() == k.to_lowercase()) {
            out.push(k.to_string());
        }
    }
    out
}

pub fn parse_iptc(s: &str) -> Iptc {
    Iptc {
        title: first_val(s, "dc:title"),
        description: first_val(s, "dc:description"),
        creator: list_val(s, "dc:creator").join("; "),
        rights: first_val(s, "dc:rights"),
        city: first_val(s, "photoshop:City"),
        country: first_val(s, "photoshop:Country"),
        keywords: clean_keywords(list_val(s, "dc:subject")),
    }
}

pub fn read_iptc(path: &Path) -> Iptc {
    fs::read_to_string(sidecar(path)).map(|s| parse_iptc(&s)).unwrap_or_default()
}

/// Transforme `<rdf:Description ... />` en balise ouvrante + fermante, et ajoute
/// les espaces de noms dc et photoshop s'ils manquent.
fn open_description(s: String) -> String {
    let Some(i) = s.find("<rdf:Description") else { return s };
    let Some(gt) = tag_end(&s, i) else { return s };
    let mut tag = s[i..gt].to_string(); // sans le '>'
    let self_closing = tag.ends_with('/');
    if self_closing {
        tag.pop();
        tag.truncate(tag.trim_end().len());
    }
    for (prefix, ns) in [("dc", NS_DC), ("photoshop", NS_PS)] {
        let decl = format!("xmlns:{prefix}=");
        if !tag.contains(&decl) && !s[..i].contains(&decl) {
            tag.push_str(&format!("\n    {decl}\"{ns}\""));
        }
    }
    let end = if self_closing { ">\n  </rdf:Description>" } else { ">" };
    format!("{}{}{}{}", &s[..i], tag, end, &s[gt + 1..])
}

/// Remplace, ajoute ou retire une propriété structurée (élément complet).
fn set_elem(s: &str, name: &str, xml: Option<&str>) -> String {
    let mut s = s.to_string();
    while let Some((a, b, _)) = find_attr(&s, name) {
        s = format!("{}{}", &s[..a], &s[b..]);
    }
    if let Some((a, _, _, end)) = find_elem(&s, name, 0) {
        return match xml {
            Some(x) => format!("{}{x}{}", &s[..a], &s[end..]),
            None => format!("{}{}", s[..a].trim_end(), &s[end..]),
        };
    }
    let Some(x) = xml else { return s };
    // Juste après la balise ouvrante du bloc principal : la première `</rdf:Description>`
    // peut fermer un bloc imbriqué (crs:Look, masques Lightroom…).
    let Some(d) = s.find("<rdf:Description") else { return s };
    let Some(gt) = tag_end(&s, d) else { return s };
    if s.as_bytes()[gt - 1] == b'/' {
        return s;
    }
    format!("{}\n   {x}{}", &s[..gt + 1], &s[gt + 1..])
}

/// Titre, légende, copyright : on remplace seulement la langue x-default
/// et on garde les autres (fr-FR, en-US…). Vide = on retire la propriété.
fn set_alt(s: &str, name: &str, v: &str) -> String {
    if v.is_empty() {
        return set_elem(s, name, None);
    }
    if let Some((_, a, b, _)) = find_elem(s, name, 0) {
        if let Some((_, aa, ab, _)) = find_elem(&s[a..b], "rdf:Alt", 0) {
            let (aa, ab) = (a + aa, a + ab);
            let inner = &s[aa..ab];
            let mut at = 0;
            while let Some((st, ia, ib, end)) = find_elem(inner, "rdf:li", at) {
                if inner[st..ia].contains("x-default") {
                    if ia == ib && inner[..ia].ends_with("/>") {
                        // <rdf:li xml:lang="x-default"/> : on remplace la balise entière.
                        let li = format!("<rdf:li xml:lang=\"x-default\">{}</rdf:li>", esc(v));
                        return format!("{}{li}{}", &s[..aa + st], &s[aa + end..]);
                    }
                    return format!("{}{}{}", &s[..aa + ia], esc(v), &s[aa + ib..]);
                }
                at = end.max(st + 1);
            }
            if aa > a && s.as_bytes()[aa - 1] == b'>' {
                let li = format!("<rdf:li xml:lang=\"x-default\">{}</rdf:li>", esc(v));
                return format!("{}{li}{}", &s[..aa], &s[aa..]);
            }
        }
    }
    set_elem(s, name, Some(&alt_xml(name, v)))
}

/// Retire de lr:hierarchicalSubject (Lightroom, Capture One) les mots-clés dont
/// le dernier niveau (après « | ») est dans `rm` (en minuscules).
fn remove_hierarchical(s: &str, rm: &[String]) -> String {
    let name = "lr:hierarchicalSubject";
    let Some((_, a, b, _)) = find_elem(s, name, 0) else { return s.to_string() };
    let inner = &s[a..b];
    let mut kept = String::new();
    let mut last = 0;
    let mut left = 0;
    let mut at = 0;
    while let Some((st, ia, ib, end)) = find_elem(inner, "rdf:li", at) {
        let v = unescape(inner[ia..ib].trim());
        let leaf = v.rsplit('|').next().unwrap_or("").trim().to_lowercase();
        if rm.contains(&leaf) {
            let cut = inner[..st].trim_end().len().max(last);
            kept.push_str(&inner[last..cut]);
            last = end;
        } else {
            left += 1;
        }
        at = end.max(st + 1);
    }
    if last == 0 {
        return s.to_string();
    }
    if left == 0 {
        return set_elem(s, name, None);
    }
    kept.push_str(&inner[last..]);
    format!("{}{kept}{}", &s[..a], &s[b..])
}

fn alt_xml(name: &str, v: &str) -> String {
    format!("<{name}><rdf:Alt><rdf:li xml:lang=\"x-default\">{}</rdf:li></rdf:Alt></{name}>", esc(v))
}

fn list_xml(name: &str, kind: &str, items: &[String]) -> String {
    let li: String = items.iter().map(|k| format!("<rdf:li>{}</rdf:li>", esc(k))).collect();
    format!("<{name}><rdf:{kind}>{li}</rdf:{kind}></{name}>")
}

pub fn update_iptc(path: &Path, p: &IptcPatch) -> io::Result<Iptc> {
    let s = edit(path, |s| {
        let mut s = open_description(s);
        let some = |v: &Option<String>| v.as_ref().map(|v| v.trim().to_string());
        for (name, v) in [("dc:title", some(&p.title)), ("dc:description", some(&p.description)), ("dc:rights", some(&p.rights))] {
            if let Some(v) = v {
                s = set_alt(&s, name, &v);
            }
        }
        if let Some(v) = some(&p.creator) {
            let names = clean_keywords(v.split(';').map(String::from));
            s = set_elem(&s, "dc:creator", (!names.is_empty()).then(|| list_xml("dc:creator", "Seq", &names)).as_deref());
        }
        for (name, v) in [("photoshop:City", some(&p.city)), ("photoshop:Country", some(&p.country))] {
            if let Some(v) = v {
                s = set_elem(&s, name, (!v.is_empty()).then(|| format!("<{name}>{}</{name}>", esc(&v))).as_deref());
            }
        }
        if !p.keywords_add.is_empty() || !p.keywords_remove.is_empty() {
            let rm: Vec<String> = p.keywords_remove.iter().map(|k| k.trim().to_lowercase()).collect();
            let kw = clean_keywords(
                list_val(&s, "dc:subject")
                    .into_iter()
                    .filter(|k| !rm.contains(&k.trim().to_lowercase()))
                    .chain(p.keywords_add.iter().cloned()),
            );
            s = set_elem(&s, "dc:subject", (!kw.is_empty()).then(|| list_xml("dc:subject", "Bag", &kw)).as_deref());
            if !rm.is_empty() {
                s = remove_hierarchical(&s, &rm);
            }
        }
        s
    })?;
    Ok(parse_iptc(&s))
}

// ---------- orientation (rotation sans perte) ----------

const NS_TIFF: &str = "http://ns.adobe.com/tiff/1.0/";

/// Orientation EXIF (1 à 8) notée dans le XMP (tiff:Orientation), comme
/// l'écrivent Lightroom, Bridge et Capture One. Elle prime sur celle du fichier.
pub fn orientation(path: &Path) -> Option<u8> {
    let s = fs::read_to_string(sidecar(path)).ok()?;
    find_val(&s, "tiff:Orientation")
        .and_then(|v| v.trim().parse::<u8>().ok())
        .filter(|o| (1..=8).contains(o))
}

/// Écrit l'orientation dans le XMP sans toucher au reste (réglages Lightroom…).
pub fn set_orientation(path: &Path, o: u8) -> io::Result<()> {
    if !(1..=8).contains(&o) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "orientation invalide"));
    }
    edit(path, |s| {
        let mut s = set_prop(&s, "tiff:Orientation", Some(&o.to_string()));
        if !s.contains("xmlns:tiff=") {
            if let Some(i) = s.find("<rdf:Description") {
                let at = i + "<rdf:Description".len();
                s = format!("{} xmlns:tiff=\"{NS_TIFF}\"{}", &s[..at], &s[at..]);
            }
        }
        s
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_attribute_and_element_forms() {
        let a = r#"<rdf:Description xmp:Rating="4" xmp:Label="Approved"/>"#;
        assert_eq!(parse(a), Meta { rating: 4, label: Some("green".into()), keywords: vec![] });
        let b = "<rdf:Description><xmp:Rating>-1</xmp:Rating><xmp:Label>Rouge</xmp:Label></rdf:Description>";
        assert_eq!(parse(b), Meta { rating: -1, label: Some("red".into()), keywords: vec![] });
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
        assert_eq!(m, Meta { rating: 3, label: Some("blue".into()), keywords: vec![] });
        let s = std::fs::read_to_string(&sc).unwrap();
        assert!(s.contains("crs:Exposure2012=\"+0.50\""));
        assert!(s.contains("xmlns:xmp="));
        let m = update(&img, Some(5), Some(None)).unwrap();
        assert_eq!(m, Meta { rating: 5, label: None, keywords: vec![] });
        assert!(!std::fs::read_to_string(&sc).unwrap().contains("xmp:Label"));
        // Nouveau fichier
        let img2 = dir.join("NEW.ARW");
        let _ = std::fs::remove_file(sidecar(&img2));
        assert_eq!(update(&img2, None, Some(Some("red"))).unwrap().label.as_deref(), Some("red"));
        assert_eq!(read(&img2).label.as_deref(), Some("red"));
    }

    fn tmp_dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("planche_iptc_{tag}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn iptc_keeps_lightroom_settings() {
        let dir = tmp_dir("lr");
        let img = dir.join("DSC_0002.NEF");
        let lr = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" crs:Exposure2012="+0.50" xmp:Rating="2"/></rdf:RDF></x:xmpmeta>"#;
        std::fs::write(sidecar(&img), lr).unwrap();
        let patch = IptcPatch {
            title: Some("Mariage Awa".into()),
            creator: Some("Studio 8".into()),
            rights: Some("© Studio 8 2026".into()),
            keywords_add: vec!["mariage".into(), "Abidjan".into(), "MARIAGE".into(), " ".into()],
            ..Default::default()
        };
        let m = update_iptc(&img, &patch).unwrap();
        assert_eq!(m.title, "Mariage Awa");
        assert_eq!(m.creator, "Studio 8");
        assert_eq!(m.rights, "© Studio 8 2026");
        assert_eq!(m.keywords, ["mariage", "Abidjan"]);
        let s = std::fs::read_to_string(sidecar(&img)).unwrap();
        assert!(s.contains("crs:Exposure2012=\"+0.50\""));
        assert!(s.contains("xmlns:dc="));
        assert!(s.contains("xmlns:photoshop="));
        assert!(s.contains("</rdf:Description>"));
        assert_eq!(read_iptc(&img), m);
        assert_eq!(parse(&s).keywords, ["mariage", "Abidjan"]);
        assert_eq!(parse(&s).rating, 2);
        // Retrait sans casse, ajout sans doublon, le reste inchangé.
        let p2 = IptcPatch {
            keywords_remove: vec!["ABIDJAN".into()],
            keywords_add: vec!["Mariage".into(), "église".into()],
            city: Some("Abidjan".into()),
            ..Default::default()
        };
        let m2 = update_iptc(&img, &p2).unwrap();
        assert_eq!(m2.keywords, ["mariage", "église"]);
        assert_eq!(m2.title, "Mariage Awa");
        assert_eq!(m2.city, "Abidjan");
        // Some("") retire.
        let m3 = update_iptc(&img, &IptcPatch { title: Some(String::new()), ..Default::default() }).unwrap();
        assert_eq!(m3.title, "");
        let s = std::fs::read_to_string(sidecar(&img)).unwrap();
        assert!(!s.contains("dc:title"));
        assert!(s.contains("crs:Exposure2012=\"+0.50\""));
        // Les étoiles s'écrivent toujours après.
        assert_eq!(update(&img, Some(4), None).unwrap().keywords, ["mariage", "église"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn iptc_special_characters_round_trip() {
        let dir = tmp_dir("esc");
        let img = dir.join("A.jpg");
        let t = r#"Café & "thé" <b>"#;
        let m = update_iptc(&img, &IptcPatch {
            title: Some(t.into()),
            description: Some("Été à Grand-Bassam".into()),
            country: Some("Côte d'Ivoire".into()),
            keywords_add: vec!["R&D".into(), "<x>".into()],
            ..Default::default()
        })
        .unwrap();
        assert_eq!(m.title, t);
        assert_eq!(m.description, "Été à Grand-Bassam");
        assert_eq!(m.country, "Côte d'Ivoire");
        assert_eq!(m.keywords, ["R&D", "<x>"]);
        let s = std::fs::read_to_string(sidecar(&img)).unwrap();
        assert!(s.contains("Café &amp; &quot;thé&quot; &lt;b&gt;"));
        assert_eq!(read_iptc(&img), m);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn iptc_creates_missing_xmp_and_reads_attributes() {
        let dir = tmp_dir("new");
        let img = dir.join("NEW.CR3");
        assert!(!sidecar(&img).exists());
        assert_eq!(read_iptc(&img), Iptc::default());
        let m = update_iptc(&img, &IptcPatch {
            creator: Some("Awa; Koffi".into()),
            keywords_add: vec!["portrait".into()],
            ..Default::default()
        })
        .unwrap();
        assert!(sidecar(&img).exists());
        assert_eq!(m.creator, "Awa; Koffi");
        assert_eq!(read(&img).keywords, ["portrait"]);
        // Forme attribut (photoshop:City="X") lue puis remplacée.
        let a = r#"<rdf:Description rdf:about="" photoshop:City="Yamoussoukro" dc:subject="solo"/>"#;
        let i = parse_iptc(a);
        assert_eq!(i.city, "Yamoussoukro");
        assert_eq!(i.keywords, ["solo"]);
        let b = set_elem(&open_description(a.into()), "photoshop:City", Some("<photoshop:City>Bouaké</photoshop:City>"));
        assert!(!b.contains("Yamoussoukro"));
        assert_eq!(parse_iptc(&b).city, "Bouaké");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn iptc_goes_into_main_block_not_crs_look() {
        let dir = tmp_dir("look");
        let img = dir.join("DSC_0003.NEF");
        let lr = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Exposure2012="+0.50"><crs:Look><rdf:Description crs:Name="Adobe Color" crs:Amount="1"><crs:Parameters><rdf:Description crs:Version="15.0"/></crs:Parameters></rdf:Description></crs:Look></rdf:Description></rdf:RDF></x:xmpmeta>"#;
        std::fs::write(sidecar(&img), lr).unwrap();
        update_iptc(&img, &IptcPatch { keywords_add: vec!["mariage".into()], title: Some("Awa".into()), ..Default::default() }).unwrap();
        let s = std::fs::read_to_string(sidecar(&img)).unwrap();
        let look = s.find("<crs:Look>").unwrap();
        let look_end = s.find("</crs:Look>").unwrap();
        let kw = s.find("<dc:subject>").unwrap();
        let ti = s.find("<dc:title>").unwrap();
        assert!(kw < look && ti < look, "{s}");
        assert!(s[look..look_end].contains(r#"<rdf:Description crs:Name="Adobe Color" crs:Amount="1"><crs:Parameters>"#));
        assert_eq!(read_iptc(&img).keywords, ["mariage"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn numeric_entities_are_decoded() {
        let x = r#"<rdf:Description><dc:description><rdf:Alt><rdf:li xml:lang="x-default">Ligne 1&#xA;Ligne 2 &#233;t&#xe9; &amp;#x41; &bad; & fin</rdf:li></rdf:Alt></dc:description></rdf:Description>"#;
        assert_eq!(parse_iptc(x).description, "Ligne 1\nLigne 2 été &#x41; &bad; & fin");
        assert_eq!(unescape("é&"), "é&");
    }

    #[test]
    fn alt_keeps_other_languages_and_hierarchical_follows() {
        let x = r#"<rdf:Description rdf:about="" xmlns:lr="http://ns.adobe.com/lightroom/1.0/"><dc:description><rdf:Alt><rdf:li xml:lang="x-default">Vieux</rdf:li><rdf:li xml:lang="en-US">Old</rdf:li></rdf:Alt></dc:description><dc:subject><rdf:Bag><rdf:li>Abidjan</rdf:li><rdf:li>mariage</rdf:li></rdf:Bag></dc:subject><lr:hierarchicalSubject><rdf:Bag><rdf:li>Lieux|Abidjan</rdf:li><rdf:li>Fêtes|mariage</rdf:li></rdf:Bag></lr:hierarchicalSubject></rdf:Description>"#;
        let s = set_alt(x, "dc:description", "Nouveau & beau");
        assert!(s.contains(r#"<rdf:li xml:lang="en-US">Old</rdf:li>"#));
        assert_eq!(parse_iptc(&s).description, "Nouveau & beau");
        let fr = r#"<rdf:Description><dc:title><rdf:Alt><rdf:li xml:lang="fr-FR">Titre</rdf:li></rdf:Alt></dc:title></rdf:Description>"#;
        let s2 = set_alt(fr, "dc:title", "Neuf");
        assert!(s2.contains("fr-FR"));
        assert_eq!(parse_iptc(&s2).title, "Neuf");
        let h = remove_hierarchical(&s, &["abidjan".into()]);
        assert!(!h.contains("Lieux|Abidjan"));
        assert!(h.contains("<rdf:li>Fêtes|mariage</rdf:li>"));
        let h2 = remove_hierarchical(&h, &["mariage".into()]);
        assert!(!h2.contains("lr:hierarchicalSubject>"));
        assert!(h2.contains("<dc:subject>"));
    }

    #[test]
    fn orientation_in_sidecar() {
        let dir = tmp_dir("orient");
        let img = dir.join("DSC_0003.NEF");
        assert_eq!(orientation(&img), None);
        set_orientation(&img, 6).unwrap();
        assert_eq!(orientation(&img), Some(6));
        let s = std::fs::read_to_string(sidecar(&img)).unwrap();
        assert!(s.contains("xmlns:tiff=") && s.contains("tiff:Orientation=\"6\""));
        // Les notes et réglages existants restent en place.
        update(&img, Some(4), None).unwrap();
        set_orientation(&img, 8).unwrap();
        assert_eq!(orientation(&img), Some(8));
        assert_eq!(read(&img).rating, 4);
        assert_eq!(std::fs::read_to_string(sidecar(&img)).unwrap().matches("xmlns:tiff=").count(), 1);
        // XMP Lightroom avec élément et namespace déjà là.
        let img2 = dir.join("DSC_0004.NEF");
        std::fs::write(sidecar(&img2), r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" crs:Exposure2012="+0.50"><tiff:Orientation>1</tiff:Orientation></rdf:Description></rdf:RDF></x:xmpmeta>"#).unwrap();
        assert_eq!(orientation(&img2), Some(1));
        set_orientation(&img2, 3).unwrap();
        assert_eq!(orientation(&img2), Some(3));
        assert!(std::fs::read_to_string(sidecar(&img2)).unwrap().contains("crs:Exposure2012"));
        assert!(set_orientation(&img2, 9).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

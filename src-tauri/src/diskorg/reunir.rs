//! « Réunir par personne » : les shootings où l'on voit surtout le même visage, rangés dans des dossiers
//! différents, rejoignent CLIENTS|MODELES / <Nom> / PHOTOS / Shooting N.
//! Rien ne bouge avant que le photographe ait vu la liste (d'où → où) et coché. Chaque dossier part entier,
//! sur le même disque : étoiles, réglages Capture One, fiche et liens en ligne partent avec lui.
//! Un mariage, un événement ou un dossier « pas concerné » n'est jamais proposé.

use super::*;
use crate::{find as search, people, shoots};

/// En dessous, deux séances ne se ressemblent pas assez pour être cochées d'office.
const SURE: f32 = people::SAME_FACE + 0.06;
/// Autant de personnes différentes sur un même shooting : sans doute une fête, jamais coché d'office.
const CROWD: usize = 5;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    /// Le shooting, sur son disque : « CLIENTS/Awa K/PHOTOS/Shooting 1 ».
    pub rel: String,
    pub date: String,
    /// Photos où est ce visage.
    pub photos: usize,
    pub cover: String,
    /// Vide : je suis sûr. Sinon, pourquoi la ligne n'est pas cochée.
    pub why: String,
    /// Client écrit sur la fiche, s'il n'a pas le nom de la personne : il sera remplacé.
    pub client: String,
}
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub id: String,
    pub name: Option<String>,
    /// Nom proposé, lu sur un dossier.
    pub hint: Option<String>,
    pub face: Option<String>,
    pub root: String,
    pub drive: String,
    /// client | perso
    pub category: String,
    pub rows: Vec<Row>,
}
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Together {
    pub persons: Vec<Found>,
    /// Photos déjà regardées, tous disques réunis.
    pub photos: usize,
    /// Shootings pas encore rangés au nom d'une personne : « Ranger tout le disque » d'abord.
    pub loose: usize,
}
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Move {
    pub from: String,
    pub to: String,
}
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    /// « CLIENTS/Awa »
    pub folder: String,
    pub exists: bool,
    pub moves: Vec<Move>,
    /// Shootings cochés qui y sont déjà.
    pub stay: Vec<String>,
    /// Ce dossier contient surtout les photos de quelqu'un d'autre.
    pub other: bool,
    /// Ce dossier contient des fichiers, mais je n'y ai pas vu ce visage : peut-être quelqu'un du même nom.
    pub unseen: bool,
    /// Vidéos qui resteraient dans les anciens dossiers, si on ne les coche pas.
    pub films: Vec<String>,
}
/// Ce que le photographe a accepté pour une personne : exactement la liste affichée.
#[derive(Deserialize, Clone, Debug, Default)]
pub struct Yes {
    pub name: String,
    pub category: String,
    pub moves: Vec<Move>,
}
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Done {
    pub done: usize,
    pub failed: Vec<(String, String)>,
    /// (ancien chemin, nouveau chemin), en absolu.
    pub moves: Vec<(String, String)>,
    /// Dossiers déplacés qui ont déjà une copie sur l'archive.
    pub archived: usize,
}
/// Un déplacement coupé (courant, fermeture) : ce qui avait déjà bougé.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Cut {
    pub root: String,
    pub drive: String,
    pub moves: Vec<(String, String)>,
    /// C'est encore le dernier rangement de ce disque : on peut l'annuler tout de suite.
    pub last: bool,
}
/// Le dossier que cette personne a déjà.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Home {
    pub root: String,
    pub drive: String,
    pub role: String,
    pub category: String,
    pub name: String,
    /// « CLIENTS/Awa »
    pub folder: String,
    pub shoots: usize,
}

struct Disk {
    root: PathBuf,
    cfg: drives::DriveConfig,
}
fn disks(vs: &[search::Vol]) -> HashMap<String, Disk> {
    vs.iter().filter(|v| !v.card).filter_map(|v| Some((v.id.clone(), Disk { root: v.root.clone(), cfg: drives::read_config(&v.root)? }))).collect()
}
fn comps(rel: &str) -> Vec<&str> {
    rel.split('/').filter(|c| !c.is_empty()).collect()
}
/// « CLIENTS/Awa » : le dossier de la personne.
fn person_dir(rel: &str) -> String {
    comps(rel).into_iter().take(2).collect::<Vec<_>>().join("/")
}
fn same_dir(a: &str, b: &str) -> bool {
    shoots::fold(a) == shoots::fold(b)
}
/// « Awa » et « Awa K » : tous les mots de l'un sont dans l'autre.
fn akin(a: &str, b: &str) -> bool {
    let words = |s: &str| shoots::fold(s).split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(String::from).collect::<HashSet<_>>();
    let (a, b) = (words(a), words(b));
    !a.is_empty() && !b.is_empty() && (a.is_subset(&b) || b.is_subset(&a))
}
/// Shooting photo (ou vidéo) d'un client ou d'un modèle, qu'on a le droit de déplacer : son type.
fn movable(d: &Disk, rel: &str, film: bool) -> Option<(String, Option<projects::Project>)> {
    let c = comps(rel);
    let (key, video) = d.cfg.layout.named_shoot(c.iter().copied())?;
    let p = abs(&d.root, rel);
    let single = |k: &str| k.is_empty() || k == "client" || k == "perso";
    if c.len() != 4 || video != film || !single(&key) || !p.is_dir() || drives::off_limits(Path::new(rel)) || drives::holds_off_limits(&p) {
        return None;
    }
    let sheet = projects::load(&p);
    sheet.as_ref().is_none_or(|s| single(&s.category)).then_some((key, sheet))
}
fn mains(dir: &Path, on: &HashMap<String, Disk>) -> Result<people::Mains, String> {
    people::mains(dir, &|vol, rel| {
        let c = comps(rel);
        on.get(vol)?.cfg.layout.named_shoot(c.iter().copied())?;
        Some(c[..4].join("/"))
    })
}

/// Jour de la séance : sa fiche, sinon la date d'une photo.
fn date_of(vs: &[search::Vol], x: &people::Seance, sheet: Option<&projects::Project>) -> String {
    let taken = || search::at(vs, &x.vol, &x.cover).and_then(|p| fs::metadata(p).ok()).and_then(|m| m.modified().ok()).map(|t| crate::files::ymd(crate::scan::ms(Ok(t))));
    sheet.map(|p| p.shoot_date.clone()).filter(|s| parse_date(s).is_some()).or_else(taken).unwrap_or_default()
}

pub(crate) fn find(dir: &Path, vs: &[search::Vol]) -> Result<Together, String> {
    let on = disks(vs);
    let m = mains(dir, &on)?;
    let likes = people::likes(dir, &m)?;
    let loose: HashSet<(&str, String)> = m.others.iter().filter_map(|(vol, rel)| {
        let d = on.get(vol)?;
        let c = comps(rel);
        let p = (1..=c.len()).map(|n| c[..n].join("/")).find(|p| noms::old_place(&d.cfg.layout, p))?;
        (!drives::off_limits(Path::new(&p)) && abs(&d.root, &p).is_dir()).then_some((vol.as_str(), p))
    }).collect();
    let mut out = Together { loose: loose.len(), photos: m.photos, ..Default::default() };

    // Une marque a souvent plusieurs modèles dans son dossier : le visage ne dit plus à qui est le shooting.
    let mut inside: HashMap<(&str, String), HashSet<usize>> = HashMap::new();
    for x in &m.seances {
        inside.entry((&x.vol, shoots::fold(&person_dir(&x.rel)))).or_default().insert(x.who);
    }
    let ok: Vec<(usize, String, Option<projects::Project>)> = m.seances.iter().enumerate()
        .filter_map(|(i, x)| movable(on.get(&x.vol)?, &x.rel, false).map(|(k, p)| (i, k, p))).collect();
    let apart = |vol: &str, l: &[(usize, String)]| l.iter().map(|(i, _)| shoots::fold(&person_dir(&m.seances[*i].rel))).collect::<HashSet<_>>().len() > 1 && on.contains_key(vol);
    let mut by: HashMap<(&str, usize), Vec<(usize, String)>> = HashMap::new();
    for (i, k, _) in &ok {
        by.entry((&m.seances[*i].vol, m.seances[*i].who)).or_default().push((*i, k.clone()));
    }
    // Un visage sans nom, vu dans un seul dossier, qui ressemble à quelqu'un : proposé avec cette personne, décoché.
    for (i, k, _) in &ok {
        let x = &m.seances[*i];
        if let Some(w) = likes[*i].maybe.filter(|_| !apart(&x.vol, &by[&(x.vol.as_str(), x.who)])) {
            by.entry((&x.vol, w)).or_default().push((*i, k.clone()));
        }
    }
    let by: Vec<_> = by.into_iter().filter(|((v, _), l)| apart(v, l)).collect();
    let faces = people::faces_of(dir, &by.iter().map(|((_, w), _)| m.heads[*w].id.as_str()).collect())?;
    for ((vol, w), l) in by {
        let (h, d) = (&m.heads[w], &on[vol]);
        let called = h.name.clone().or_else(|| h.hint.clone()).unwrap_or_default();
        // Client ou modèle : là où est déjà son dossier, sinon là où elle a le plus de shootings.
        let own: Vec<&(usize, String)> = l.iter().filter(|(i, _)| comps(&m.seances[*i].rel)[1].trim() == called || same_dir(comps(&m.seances[*i].rel)[1].trim(), &called)).collect();
        let perso = |l: &[&(usize, String)]| l.iter().filter(|x| x.1 == "perso").count() * 2 > l.len();
        let category = if if own.is_empty() { perso(&l.iter().collect::<Vec<_>>()) } else { perso(&own) } { "perso" } else { "client" };
        let mut rows: Vec<Row> = l.iter().map(|(i, _)| {
            let (x, k) = (&m.seances[*i], &likes[*i]);
            let sheet = ok.iter().find(|o| o.0 == *i).and_then(|o| o.2.as_ref());
            let folder = comps(&x.rel)[1].trim();
            let client = sheet.map(|p| p.client.trim()).filter(|c| !c.is_empty() && !called.is_empty() && !akin(c, &called)).unwrap_or_default();
            let why = if x.who != w {
                format!("Ce visage ressemble à celui de {}, sans certitude.", h.name.as_deref().unwrap_or("cette personne"))
            } else if x.crowd >= CROWD {
                "Il y a beaucoup de monde sur ces photos : un mariage ou un événement ?".into()
            } else if x.next * 2 > x.photos {
                "Une autre personne est aussi sur beaucoup de ces photos.".into()
            } else if x.photos * 5 < x.seen {
                format!("Je ne vois ce visage que sur {} photos sur {}.", x.photos, x.seen)
            } else if !k.told && k.same.is_some_and(|s| s < SURE) {
                "Le visage ressemble, mais pas assez pour être sûr.".into()
            } else if inside[&(vol, shoots::fold(&person_dir(&x.rel)))].len() > 1 && !same_dir(folder, &called) {
                format!("« {folder} » contient aussi d'autres personnes : c'est peut-être une marque.")
            } else if !called.is_empty() && !akin(folder, &called) {
                format!("Ce dossier porte un autre nom, « {folder} » : c'est peut-être votre client.")
            } else if !client.is_empty() {
                format!("Sur la fiche, le client est « {client} ».")
            } else {
                String::new()
            };
            Row {
                rel: x.rel.clone(), photos: x.photos, why, client: client.into(),
                date: date_of(vs, x, sheet),
                cover: search::at(vs, vol, &x.cover).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
            }
        }).collect();
        rows.sort_by(|a, b| a.date.cmp(&b.date).then_with(|| a.rel.cmp(&b.rel)));
        out.persons.push(Found {
            id: h.id.clone(), name: h.name.clone(), hint: h.hint.clone(), face: faces.get(&h.id).cloned(),
            root: d.root.to_string_lossy().into_owned(), drive: d.cfg.name.clone(), category: category.into(), rows,
        });
    }
    // Les personnes nommées d'abord, puis les plus photographiées.
    out.persons.sort_by(|a, b| a.name.is_none().cmp(&b.name.is_none()).then(b.rows.len().cmp(&a.rows.len())).then_with(|| (&a.name, &a.id).cmp(&(&b.name, &b.id))));
    Ok(out)
}

/// Où ira chaque shooting coché. `id` : la personne, pour voir si son futur dossier est déjà à quelqu'un d'autre.
/// `films` : vidéos cochées à part, parce qu'aucune date ne les relie à ses photos.
#[allow(clippy::too_many_arguments)]
pub(crate) fn plan(dir: &Path, vs: &[search::Vol], root: &Path, id: &str, name: &str, category: &str, rels: &[String], films: &[String]) -> Result<Plan, String> {
    let on = disks(vs);
    let (vol, d) = on.iter().find(|(_, d)| d.root == root).ok_or("Ce disque n'est plus branché.")?;
    if category != "client" && category != "perso" {
        return Err("Choisissez client ou modèle.".into());
    }
    let name = clean_name(&drives::person_name(category, name));
    if name.is_empty() {
        return Err("Écrivez le nom de cette personne.".into());
    }
    let l = &d.cfg.layout;
    let cat = l.category(category).ok_or("Type inconnu sur ce disque.")?;
    let side = |video: bool| rel_of(root, &drives::shoot_parent(root, l, video, &cat, &name, 0, 1, 1));
    let base = side(false);
    if drives::off_limits(Path::new(&base)) {
        return Err(format!("« {name} » est marqué « pas concerné » : je n'y range rien."));
    }
    let folder = person_dir(&base);
    let mut out = Plan { exists: abs(root, &folder).is_dir(), ..Default::default() };
    let m = mains(dir, &on)?;
    let mut list: Vec<(String, String)> = rels.iter().filter_map(|r| {
        let (_, sheet) = movable(d, r, false)?;
        let seen = m.seances.iter().find(|x| x.vol == *vol && x.rel == *r);
        Some((seen.map(|x| date_of(vs, x, sheet.as_ref())).or(sheet.map(|p| p.shoot_date)).unwrap_or_default(), r.clone()))
    }).collect();
    if list.len() != rels.len() {
        return Err("Un de ces shootings a changé de place. Fermez cette fenêtre, puis ouvrez-la de nouveau.".into());
    }
    // `rels` arrive dans l'ordre des dates affichées ; une fiche plus précise passe devant.
    if list.iter().all(|x| parse_date(&x.0).is_some()) {
        list.sort_by(|a, b| a.0.cmp(&b.0));
    }
    let mut last: HashMap<bool, u32> = HashMap::new();
    let mut used: HashSet<String> = HashSet::new();
    let mut add = |from: &str, video: bool, out: &mut Plan| {
        let parent = side(video);
        let n = last.entry(video).or_insert_with(|| noms::last_number(root, &parent));
        *n += 1;
        // « Shooting 2 - DOT » garde « - DOT ».
        let old = last_comp(from);
        let tail = old.split_once(' ').map_or("", |x| x.1).trim_start_matches(|c: char| c.is_ascii_digit());
        out.moves.push(Move { from: from.into(), to: join_rel(&parent, &format!("{} {n}{tail}", drives::shoot_word(video))) });
    };
    let mut from: Vec<String> = Vec::new();
    for (date, rel) in list {
        if same_dir(parent_rel(&rel), &base) {
            out.stay.push(rel);
            continue;
        }
        add(&rel, false, &mut out);
        from.push(person_dir(&rel));
        // Les vidéos du même jour, dans le même dossier, partent avec les photos.
        if let Some(v) = noms::twin(root, l, &rel, &date).filter(|v| parse_date(&date).is_some() && movable(d, v, true).is_some() && used.insert(v.clone())) {
            add(&v, true, &mut out);
        }
    }
    from.sort();
    from.dedup();
    for p in from.iter().filter(|p| !same_dir(p, &folder)) {
        let side = join_rel(p, &l.videos);
        let mut left: Vec<String> = shoots::subdirs(&abs(root, &side)).iter().map(|v| join_rel(&side, &noms::raw_name(v))).filter(|v| movable(d, v, true).is_some() && !used.contains(v)).collect();
        left.sort();
        for v in left {
            if films.contains(&v) {
                add(&v, true, &mut out);
            }
            out.films.push(v);
        }
    }
    let there: Vec<bool> = m.seances.iter().filter(|x| x.vol == *vol && same_dir(&person_dir(&x.rel), &folder)).filter(|x| m.heads[x.who].id == id || !rels.contains(&x.rel)).map(|x| m.heads[x.who].id == id).collect();
    out.other = there.contains(&false);
    out.unseen = there.is_empty() && out.stay.is_empty() && out.exists && has_files(&abs(root, &folder));
    out.folder = folder;
    Ok(out)
}

type Old = (String, String, String, String);
/// La fiche passe au nom de la personne ; l'ancien contenu est noté avant (annulation).
fn dress(cx: &mut Ctx, unit: u32, rel: &str, y: &Yes) -> Result<Option<projects::Project>, String> {
    let d = abs(cx.root, rel);
    let Some(mut p) = projects::load(&d) else { return Ok(None) };
    let was = p.clone();
    let old: Old = (p.name.clone(), p.client.clone(), p.category.clone(), p.exports.clone());
    cx.j.write(unit, "personne", &serde_json::to_string(&old).map_err(|e| e.to_string())?, rel)?;
    // Un titre choisi (« Collection été ») reste ; l'ancien nom de la personne, non.
    if p.name.trim().is_empty() || [comps(rel)[1], was.client.as_str()].iter().any(|n| same_dir(n.trim(), p.name.trim())) {
        p.name = y.name.clone();
    }
    p.client = y.name.clone();
    p.category = y.category.clone();
    projects::save(&d, &p)?;
    Ok(Some(was))
}
/// Annulation : la fiche retrouve son nom, son client, son type et la place de ses retouches.
pub(super) fn give_back(d: &Path, old: &str) {
    if let (Some(mut p), Ok((name, client, category, exports))) = (projects::load(d), serde_json::from_str::<Old>(old)) {
        (p.name, p.client, p.category, p.exports) = (name, client, category, exports);
        let _ = projects::save(d, &p);
    }
}

/// Déplace exactement la liste acceptée. Une ligne impossible est dite et laissée en place ; les autres continuent.
pub(crate) fn apply(app: Option<&AppHandle>, store: &Path, root: &Path, sets: &[Yes], job: &str) -> Result<Done, String> {
    let lock = state_lock(root);
    let _l = lock.lock().unwrap_or_else(|e| e.into_inner());
    let cfg = drives::read_config(root).ok_or("Ce disque n'est pas enregistré dans Studio 8.")?;
    check_writable(root)?;
    let mut st = load_state(store, root).unwrap_or_else(|| State { version: STATE_VERSION, key: drive_key(root), drive_name: cfg.name.clone(), root_hint: root.to_string_lossy().into_owned(), ..Default::default() });
    if st.phase == "applying" {
        return Err("Un rangement de ce disque n'est pas fini. Terminez-le d'abord (ou annulez-le), puis revenez ici.".into());
    }
    let d = Disk { root: root.into(), cfg };
    let run = now_ms().max(st.runs.iter().map(|r| r.id + 1).max().unwrap_or(0));
    st.runs.push(Run { id: run, at: now_ms(), units: 0, undone: false, kind: "personne".into() });
    // Enregistré AVANT le premier déplacement : après une coupure, tout reste annulable.
    save_state(store, root, &st)?;
    let mut j = Journal::open(store, root, run)?;
    let mut cx = Ctx { root, j: &mut j, prev: HashMap::new(), files: 0 };
    let mut rep = Done::default();
    let mut prog = Prog::new(app, job);
    let total: usize = sets.iter().map(|y| y.moves.len()).sum();
    // Numéros à part de ceux des blocs du plan.
    let (mut unit, mut k) = (u32::MAX, 0);
    let mut left: Vec<(u32, String)> = Vec::new();
    for y in sets {
        for m in &y.moves {
            prog.emit("rangement", k, total, &m.from, false);
            if let Some(app) = app {
                let _ = app.emit("copy-progress", files::Progress { done: k, total, name: last_comp(&person_dir(&m.to)).to_string(), job: job.into() });
            }
            k += 1;
            unit -= 1;
            match one(&mut cx, &d, unit, y, m) {
                Ok(archived) => {
                    rep.done += 1;
                    rep.archived += usize::from(archived);
                    left.push((unit, m.from.clone()));
                    rep.moves.push((abs(root, &m.from).to_string_lossy().into_owned(), abs(root, &m.to).to_string_lossy().into_owned()));
                }
                Err(e) => {
                    sweep(root, read_journal(store, root).iter().filter(|e| e.run == run && e.unit == unit));
                    rep.failed.push((m.from.clone(), e));
                }
            }
        }
    }
    for (u, from) in &left {
        cx.drop_old(*u, from);
    }
    if let Some(r) = st.runs.iter_mut().find(|r| r.id == run) {
        r.units = rep.done;
        // Rien n'a bougé : ce passage ne compte pas.
        r.undone = rep.done == 0;
    }
    // Les dossiers ont bougé et le passage est déjà enregistré : un refus ici ne doit pas faire croire que rien
    // n'a changé. Au pire, `cuts` termine le travail à la prochaine ouverture.
    for _ in 0..5 {
        if save_state(store, root, &st).is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Ok(rep)
}
impl Ctx<'_> {
    /// Les dossiers de la personne devenus vides : PHOTOS d'abord, puis « Awa K ».
    fn drop_old(&mut self, unit: u32, from: &str) {
        for dir in [parent_rel(from).to_string(), person_dir(from)] {
            let _ = self.drop_empty(unit, &dir);
        }
    }
}
/// Dossiers créés pour un déplacement qui n'a pas eu lieu : retirés s'ils sont restés vides.
fn sweep<'a>(root: &Path, l: impl DoubleEndedIterator<Item = &'a JEntry>) {
    for e in l.rev().filter(|e| e.op == "mkdir") {
        let _ = fs::remove_dir(abs(root, &e.to));
    }
}

/// Déplacements coupés sur les disques branchés : ce qui reste à faire est fait (fiche d'un shooting pas encore
/// parti, dossiers vides), et chacun n'est annoncé qu'une fois.
pub(crate) fn cuts(store: &Path, roots: &[PathBuf]) -> Vec<Cut> {
    let mut out = Vec::new();
    for root in roots {
        let lock = state_lock(root);
        // Un rangement est en cours sur ce disque : ce n'est pas une coupure.
        let Ok(_l) = lock.try_lock() else { continue };
        let Some(mut st) = load_state(store, root) else { continue };
        let torn: Vec<u64> = st.runs.iter().filter(|r| r.kind == "personne" && !r.undone && r.units == 0).map(|r| r.id).collect();
        if torn.is_empty() || check_writable(root).is_err() {
            continue;
        }
        let all = read_journal(store, root);
        for run in torn {
            let l: Vec<&JEntry> = all.iter().filter(|e| e.run == run).collect();
            let gone: Vec<&JEntry> = l.iter().copied().filter(|e| e.op == "move" && !last_comp(&e.from).starts_with("._") && !abs(root, &e.from).exists() && abs(root, &e.to).is_dir()).collect();
            for e in l.iter().filter(|e| e.op == "personne" && !gone.iter().any(|g| g.unit == e.unit)) {
                give_back(&abs(root, &e.to), &e.from);
            }
            if let Ok(mut j) = Journal::open(store, root, run) {
                let mut cx = Ctx { root, j: &mut j, prev: HashMap::new(), files: 0 };
                gone.iter().for_each(|g| cx.drop_old(g.unit, &g.from));
            }
            sweep(root, l.iter().copied());
            let moves: Vec<(String, String)> = gone.iter().map(|g| (abs(root, &g.from).to_string_lossy().into_owned(), abs(root, &g.to).to_string_lossy().into_owned())).collect();
            let last = st.runs.iter().rev().find(|r| !r.undone).is_some_and(|r| r.id == run);
            if let Some(r) = st.runs.iter_mut().find(|r| r.id == run) {
                (r.units, r.undone) = (moves.len(), moves.is_empty());
            }
            if !moves.is_empty() {
                moves.iter().for_each(|m| projects::remember(Path::new(&m.1)));
                out.push(Cut { root: root.to_string_lossy().into_owned(), drive: st.drive_name.clone(), moves, last });
            }
        }
        let _ = save_state(store, root, &st);
    }
    out
}
/// Rend vrai si ce shooting a déjà une copie sur l'archive.
fn one(cx: &mut Ctx, d: &Disk, unit: u32, y: &Yes, m: &Move) -> Result<bool, String> {
    let gone = || format!("« {} » n'est plus à sa place, ou ne peut pas être déplacé", m.from);
    let side = |r: &str| d.cfg.layout.named_shoot(comps(r).iter().copied()).filter(|_| comps(r).len() == 4 && comps(r).join("/") == r && !r.contains(['\\', ':']) && !comps(r).contains(&".."));
    let (from, to) = (side(&m.from).ok_or_else(gone)?, side(&m.to).ok_or_else(gone)?);
    let single = |k: &str| k == "client" || k == "perso";
    if from.1 != to.1 || !single(&from.0) || to.0 != y.category || !single(&to.0) || movable(d, &m.from, from.1).is_none() {
        return Err(gone());
    }
    if drives::off_limits(Path::new(&m.to)) || drives::holds_off_limits(&abs(cx.root, &m.from)) || drives::off_limits(Path::new(&m.from)) {
        return Err("marqué « pas concerné » : je n'y touche pas".into());
    }
    if !abs(cx.root, &m.from).is_dir() {
        return Err(gone());
    }
    // À refuser avant de toucher à la fiche.
    if fs::symlink_metadata(abs(cx.root, &m.to)).is_ok() {
        return Err(format!("« {} » existe déjà", m.to));
    }
    let exports = projects::exports_under(&abs(cx.root, &m.from));
    let archived = projects::load(&abs(cx.root, &m.from)).is_some_and(|p| !p.archive_path.is_empty());
    // La fiche d'abord : si le courant coupe entre les deux, le shooting est encore à son ancienne place et
    // sera proposé de nouveau.
    let was = dress(cx, unit, &m.from, y)?;
    if let Err(e) = cx.mv(unit, &m.from, &m.to) {
        if let (Some(p), true) = (was, abs(cx.root, &m.from).is_dir()) {
            let _ = projects::save(&abs(cx.root, &m.from), &p);
        }
        return Err(e);
    }
    projects::keep_exports(&abs(cx.root, &m.to), &exports);
    projects::remember(&abs(cx.root, &m.to));
    Ok(archived)
}

/// Les dossiers que cette personne a déjà sur les disques branchés, le plus sûr d'abord.
pub(crate) fn homes(dir: &Path, vs: &[search::Vol], id: &str) -> Result<Vec<Home>, String> {
    let on = disks(vs);
    let m = mains(dir, &on)?;
    let Some(w) = m.heads.iter().position(|h| h.id == id) else { return Ok(vec![]) };
    let name = m.heads[w].name.clone().unwrap_or_default();
    // (disque, « CLIENTS/Awa ») -> type, shootings où c'est bien son visage.
    let mut by: HashMap<(String, String), (String, usize)> = HashMap::new();
    for x in m.seances.iter().filter(|x| x.who == w) {
        if let Some((key, _)) = on.get(&x.vol).and_then(|d| movable(d, &x.rel, false)) {
            by.entry((x.vol.clone(), person_dir(&x.rel))).or_insert((key, 0)).1 += 1;
        }
    }
    // Un dossier à son nom que personne n'a encore regardé.
    if !name.is_empty() {
        for (vol, d) in &on {
            for key in ["client", "perso"] {
                let Some(cat) = d.cfg.layout.category(key) else { continue };
                let p = person_dir(&rel_of(&d.root, &drives::shoot_parent(&d.root, &d.cfg.layout, false, &cat, &name, 0, 1, 1)));
                let someone = m.seances.iter().any(|x| x.vol == *vol && x.who != w && same_dir(&person_dir(&x.rel), &p));
                if !someone && abs(&d.root, &p).is_dir() && !drives::off_limits(Path::new(&p)) {
                    by.entry((vol.clone(), p)).or_insert((key.into(), 0));
                }
            }
        }
    }
    let mut out: Vec<(bool, usize, Home)> = by.into_iter().map(|((vol, folder), (category, seen))| {
        let d = &on[&vol];
        let own = last_comp(&folder).trim().to_string();
        let shoots = [&d.cfg.layout.photos, &d.cfg.layout.videos].iter().flat_map(|s| shoots::subdirs(&abs(&d.root, &join_rel(&folder, s)))).filter(|p| shoots::numbered(p)).count();
        (same_dir(&own, &name), seen, Home { root: d.root.to_string_lossy().into_owned(), drive: d.cfg.name.clone(), role: d.cfg.role.clone(), category, name: own, folder, shoots })
    }).collect();
    out.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)).then_with(|| (&a.2.drive, &a.2.folder).cmp(&(&b.2.drive, &b.2.folder))));
    Ok(out.into_iter().map(|x| x.2).collect())
}

/// Les shootings d'une même personne rangés dans des dossiers différents.
#[tauri::command]
pub async fn reunir_find(app: AppHandle) -> Result<Together, String> {
    blocking(move || find(&people::home(&app)?, &search::vols())).await
}
#[tauri::command]
pub async fn reunir_plan(app: AppHandle, root: String, id: String, name: String, category: String, dirs: Vec<String>, films: Vec<String>) -> Result<Plan, String> {
    blocking(move || plan(&people::home(&app)?, &search::vols(), Path::new(&root), &id, &name, &category, &dirs, &films)).await
}
#[tauri::command]
pub async fn reunir_apply(app: AppHandle, root: String, sets: Vec<Yes>, job: String) -> Result<Done, String> {
    let s = store(&app)?;
    blocking(move || {
        let r = PathBuf::from(&root);
        let _w = work_guard(&r)?;
        let _g = exclusive_guard(&r, Duration::from_secs(5))?;
        let res = apply(Some(&app), &s, &r, &sets, &job)?;
        people::follow(&app, &res.moves);
        if res.done > 0 {
            let _ = app.emit("planche:fs-changed", serde_json::json!({ "path": root }));
        }
        Ok(res)
    })
    .await
}
/// Au démarrage, au branchement d'un disque et à l'ouverture de la fenêtre.
#[tauri::command]
pub async fn reunir_cuts(app: AppHandle) -> Result<Vec<Cut>, String> {
    let s = store(&app)?;
    blocking(move || {
        let l = cuts(&s, &drives::mounted().into_iter().map(|d| d.1).collect::<Vec<_>>());
        l.iter().for_each(|c| people::follow(&app, &c.moves));
        Ok(l)
    })
    .await
}
#[tauri::command]
pub async fn reunir_homes(app: AppHandle, id: String) -> Result<Vec<Home>, String> {
    blocking(move || homes(&people::home(&app)?, &search::vols(), &id)).await
}

#[cfg(test)]
mod tests {
    use super::super::tests::{put, tmp, tree, CRASH};
    use super::*;

    struct Bench {
        root: PathBuf,
        store: PathBuf,
        db: PathBuf,
        vs: Vec<search::Vol>,
    }
    fn bench(tag: &str) -> Bench {
        let (root, store) = tmp(tag);
        drives::tests::register_named(&root, "baladeur");
        let db = root.with_file_name("visages");
        let vs = vec![search::Vol { id: "d1".into(), disk: "Disque".into(), root: root.clone(), card: false }];
        Bench { root, store, db, vs }
    }
    /// Un visage : la personne `k`, avec un peu de différence d'une photo à l'autre. `lean` : penche vers `to`.
    fn face(k: usize, j: usize, to: usize, lean: f32) -> Vec<f32> {
        let mut v = vec![0f32; 128];
        v[k] = 1.0;
        v[to] += lean;
        v[20 + (k * 7 + j) % 40] = 0.3;
        v
    }
    impl Bench {
        /// `n` photos dans `RAW` d'un shooting ; chaque photo montre ces visages.
        fn shoot(&self, rel: &str, date: &str, n: usize, who: &dyn Fn(usize) -> Vec<Vec<f32>>) {
            let mut l = Vec::new();
            for i in 0..n {
                let f = format!("{rel}/RAW/{}_{i}.NEF", rel.replace(['/', ' '], "_"));
                put(&self.root, &f, date);
                l.push((abs(&self.root, &f), who(i)));
            }
            people::pretend(&self.db, &self.vs, &l);
        }
        fn sheet(&self, rel: &str, p: projects::Project) {
            projects::save(&abs(&self.root, rel), &p).unwrap();
        }
        fn find(&self) -> Vec<Found> {
            find(&self.db, &self.vs).unwrap().persons
        }
        fn plan(&self, f: &Found, name: &str, cat: &str, rels: &[&str]) -> Plan {
            self.plan_with(f, name, cat, rels, &[])
        }
        fn plan_with(&self, f: &Found, name: &str, cat: &str, rels: &[&str], films: &[&str]) -> Plan {
            let own = |l: &[&str]| l.iter().map(|r| r.to_string()).collect::<Vec<_>>();
            plan(&self.db, &self.vs, &self.root, &f.id, name, cat, &own(rels), &own(films)).unwrap()
        }
        fn why(&self, rel: &str) -> String {
            self.find().iter().flat_map(|f| f.rows.clone()).find(|r| r.rel == rel).unwrap().why
        }
        fn has(&self, rel: &str) -> bool {
            abs(&self.root, rel).exists()
        }
    }
    fn sheet(id: &str, name: &str, cat: &str, date: &str) -> projects::Project {
        projects::Project { id: id.into(), name: name.into(), client: name.into(), category: cat.into(), media: "photo".into(), shoot_date: date.into(), ..Default::default() }
    }
    fn rels(f: &Found) -> Vec<(&str, bool)> {
        f.rows.iter().map(|r| (r.rel.as_str(), r.why.is_empty())).collect()
    }
    fn pair(a: &str, b: &str) -> Move {
        Move { from: a.into(), to: b.into() }
    }

    const ONE: &str = "CLIENTS/Awa/PHOTOS/Shooting 1";
    const TWO: &str = "CLIENTS/Awa K/PHOTOS/Shooting 1";
    const THREE: &str = "MODELES/Studio dimanche/PHOTOS/Shooting 2";

    #[test]
    fn the_same_face_gets_one_folder_and_everything_follows() {
        let b = bench("reunir");
        b.shoot(ONE, "2026-02-01", 5, &|i| vec![face(1, i, 1, 0.0)]);
        b.shoot(TWO, "2026-05-01", 4, &|i| vec![face(1, i + 7, 1, 0.0)]);
        b.shoot(THREE, "2026-03-01", 4, &|i| vec![face(1, i + 13, 1, 0.0)]);
        b.shoot("CLIENTS/Binta/PHOTOS/Shooting 1", "2026-03-01", 4, &|i| vec![face(2, i, 2, 0.0)]);
        // Jamais réunis : un mariage, un événement, un dossier marqué, une fiche de mariage chez les clients.
        for (i, d) in ["MARIAGES/Stella et Marc/PHOTOS/Shooting 1", "EVENEMENTS/Gala/PHOTOS/Shooting 1", "CLIENTS/Awa pas concerné/PHOTOS/Shooting 1", "CLIENTS/Dot/PHOTOS/Shooting 1"].iter().enumerate() {
            b.shoot(d, "2026-04-01", 4, &|k| vec![face(1, k + 20 + i, 1, 0.0)]);
        }
        b.sheet("CLIENTS/Dot/PHOTOS/Shooting 1", sheet("dot", "Dot", "mariage", "2026-04-01"));
        // Étoiles, réglages, galerie en ligne et vidéos du même jour.
        let raw = format!("{TWO}/RAW/{}_0", TWO.replace(['/', ' '], "_"));
        put(&b.root, &format!("{raw}.xmp"), "2026-05-02");
        put(&b.root, &format!("{TWO}/RAW/CaptureOne/Settings153/a.NEF.cos"), "2026-05-02");
        put(&b.root, &format!("{TWO}/JPEG/a.jpg"), "2026-05-03");
        put(&b.root, "CLIENTS/Awa K/VIDEOS/Tournage 1/RUSHES/C0001.MP4", "2026-05-01");
        put(&b.root, "CLIENTS/Awa K/VIDEOS/Tournage 2/RUSHES/C0009.MP4", "2026-06-01");
        let mut p = sheet("two", "Awa K", "client", "2026-05-01");
        p.notes = "à garder".into();
        p.gallery = Some(crate::online::Gallery { id: "g1".into(), url: "https://exemple/g1".into(), files: [("1.jpg".to_string(), "RAW/a.NEF".to_string())].into(), ..Default::default() });
        b.sheet(TWO, p);
        b.sheet("CLIENTS/Awa K/VIDEOS/Tournage 1", sheet("two", "Awa K", "client", "2026-05-01"));
        b.sheet("CLIENTS/Awa K/VIDEOS/Tournage 2", sheet("film", "Awa K", "client", "2026-06-01"));
        b.sheet(THREE, projects::Project { client: "Dimanche".into(), ..sheet("three", "Collection été", "perso", "2026-03-01") });

        let f = b.find();
        assert_eq!(f.len(), 1, "Binta n'a qu'un dossier : {f:#?}");
        let f = &f[0];
        assert_eq!((f.name.clone(), f.hint.as_deref(), f.category.as_str()), (None, Some("Awa"), "client"), "sans nom : on demande");
        assert!(f.face.as_ref().unwrap().starts_with("data:"));
        assert_eq!(rels(f), [(ONE, true), (THREE, false), (TWO, true)], "par date ; un autre nom de dossier est peut-être un client");
        assert_eq!(f.rows[1].client, "Dimanche", "on dit que le client de la fiche va changer");
        assert_eq!(f.rows[2].client, "", "« Awa K » est bien Awa");

        // Chercher et préparer ne changent rien sur le disque.
        let before = tree(&b.root);
        people::call(&b.db, &f.id, "Awa");
        let f = &b.find()[0];
        assert_eq!(f.name.as_deref(), Some("Awa"));
        let pl = b.plan(f, "awa", "client", &[ONE, THREE, TWO]);
        assert_eq!(pl.moves, [
            pair(THREE, "CLIENTS/Awa/PHOTOS/Shooting 2"),
            pair(TWO, "CLIENTS/Awa/PHOTOS/Shooting 3"),
            pair("CLIENTS/Awa K/VIDEOS/Tournage 1", "CLIENTS/Awa/VIDEOS/Tournage 1"),
        ]);
        assert_eq!(pl.films, ["CLIENTS/Awa K/VIDEOS/Tournage 2"], "les vidéos d'un autre jour sont dites");
        let with = b.plan_with(f, "Awa", "client", &[TWO], &["CLIENTS/Awa K/VIDEOS/Tournage 2"]);
        assert_eq!(with.moves[2], pair("CLIENTS/Awa K/VIDEOS/Tournage 2", "CLIENTS/Awa/VIDEOS/Tournage 2"), "et partent si on les coche");
        assert!(!pl.unseen);
        assert_eq!((pl.folder.as_str(), pl.exists, pl.other, pl.stay.as_slice()), ("CLIENTS/Awa", true, false, &[ONE.to_string()][..]));
        assert_eq!(tree(&b.root), before, "rien ne bouge avant l'accord");

        let yes = Yes { name: "Awa".into(), category: "client".into(), moves: pl.moves.clone() };
        let r = apply(None, &b.store, &b.root, &[yes], "").unwrap();
        assert_eq!((r.done, r.failed.len()), (3, 0), "{r:?}");
        let new = "CLIENTS/Awa/PHOTOS/Shooting 3";
        for x in ["RAW/CaptureOne/Settings153/a.NEF.cos", "JPEG/a.jpg"] {
            assert!(b.has(&format!("{new}/{x}")), "{x}");
        }
        assert!(b.has(&format!("{new}/RAW/{}_0.xmp", TWO.replace(['/', ' '], "_"))));
        let p = projects::load(&abs(&b.root, new)).unwrap();
        assert_eq!((p.id.as_str(), p.name.as_str(), p.client.as_str(), p.category.as_str(), p.notes.as_str()), ("two", "Awa", "Awa", "client", "à garder"));
        assert_eq!(p.gallery.unwrap().files["1.jpg"], "RAW/a.NEF", "le lien en ligne reste relié");
        let p = projects::load(&abs(&b.root, "CLIENTS/Awa/PHOTOS/Shooting 2")).unwrap();
        assert_eq!((p.name.as_str(), p.client.as_str(), p.category.as_str()), ("Collection été", "Awa", "client"), "un titre choisi reste");
        assert!(!b.has("MODELES/Studio dimanche"), "dossier vide retiré");
        assert!(b.has("CLIENTS/Awa K/VIDEOS/Tournage 2/RUSHES/C0009.MP4"), "l'autre tournage reste");

        // Les visages suivent sans nouvelle analyse, et il n'y a plus rien à réunir.
        people::moved(&b.db, &b.vs, &r.moves).unwrap();
        assert!(b.find().is_empty());
        let h = homes(&b.db, &b.vs, &f.id).unwrap();
        assert_eq!((h[0].folder.as_str(), h[0].category.as_str(), h[0].shoots), ("CLIENTS/Awa", "client", 4));

        // Annulation : le disque redevient exactement comme avant.
        let u = undo(None, &b.store, &b.root, "").unwrap();
        assert!(u.failed.is_empty() && u.missing.is_empty(), "{u:?}");
        assert_eq!(tree(&b.root), before);
        let p = projects::load(&abs(&b.root, THREE)).unwrap();
        assert_eq!((p.client.as_str(), p.category.as_str()), ("Dimanche", "perso"));
        people::moved(&b.db, &b.vs, &u.moves).unwrap();
        assert_eq!(b.find()[0].rows.len(), 3);
    }

    #[test]
    fn in_doubt_nothing_is_ticked() {
        let b = bench("reunir-doute");
        b.shoot(ONE, "2026-02-01", 6, &|i| vec![face(1, i, 1, 0.0)]);
        let id = { b.shoot("CLIENTS/Sœurs/PHOTOS/Shooting 1", "2026-02-02", 5, &|i| vec![face(1, i + 9, 1, 0.0), face(3, i, 3, 0.0)]); b.find()[0].id.clone() };
        // Deux visages autant l'un que l'autre.
        assert_eq!(rels(&b.find()[0]), [(ONE, true), ("CLIENTS/Sœurs/PHOTOS/Shooting 1", false)]);
        let id = people::call(&b.db, &id, "Awa");
        // Un visage qui ressemble seulement (moyenne entre les deux seuils).
        b.shoot("CLIENTS/Cousine/PHOTOS/Shooting 1", "2026-02-03", 4, &|i| vec![face(5, i, 1, 0.65)]);
        // Une marque : plusieurs modèles dans le même dossier.
        b.shoot("CLIENTS/Marque/PHOTOS/Shooting 1", "2026-02-04", 4, &|i| vec![face(1, i + 15, 1, 0.0)]);
        b.shoot("CLIENTS/Marque/PHOTOS/Shooting 2", "2026-02-05", 4, &|i| vec![face(7, i, 7, 0.0)]);
        // Peu de photos d'elle dans une grande séance.
        b.shoot("CLIENTS/Groupe/PHOTOS/Shooting 1", "2026-02-06", 20, &|i| if i < 3 { vec![face(1, i + 17, 1, 0.0)] } else { vec![] });
        let f = b.find().into_iter().find(|f| f.id == id).unwrap();
        assert_eq!(rels(&f), [
            (ONE, true),
            ("CLIENTS/Sœurs/PHOTOS/Shooting 1", false),
            ("CLIENTS/Cousine/PHOTOS/Shooting 1", false),
            ("CLIENTS/Marque/PHOTOS/Shooting 1", false),
            ("CLIENTS/Groupe/PHOTOS/Shooting 1", false),
        ], "{f:#?}");
        // « Binta » est déjà le dossier de quelqu'un d'autre : on prévient.
        b.shoot("CLIENTS/Binta/PHOTOS/Shooting 1", "2026-02-07", 4, &|i| vec![face(9, i, 9, 0.0)]);
        assert!(b.plan(&f, "Binta", "client", &[ONE]).other);
        assert!(plan(&b.db, &b.vs, &b.root, &f.id, "  ", "client", &[ONE.into()], &[]).is_err());
        assert!(plan(&b.db, &b.vs, &b.root, &f.id, "Binta", "mariage", &[ONE.into()], &[]).is_err());
    }

    #[test]
    fn a_taken_place_or_a_cut_loses_nothing() {
        let b = bench("reunir-coupure");
        b.shoot(ONE, "2026-02-01", 4, &|i| vec![face(1, i, 1, 0.0)]);
        b.shoot(TWO, "2026-05-01", 4, &|i| vec![face(1, i + 7, 1, 0.0)]);
        b.shoot(THREE, "2026-06-01", 4, &|i| vec![face(1, i + 13, 1, 0.0)]);
        b.sheet(TWO, sheet("two", "Awa K", "client", "2026-05-01"));
        let f = &b.find()[0];
        let yes = Yes { name: "Awa".into(), category: "client".into(), moves: b.plan(f, "Awa", "client", &[ONE, TWO, THREE]).moves };
        // La place a été prise après l'affichage de la liste ; un dossier interdit glissé dans la demande.
        put(&b.root, "CLIENTS/Awa/PHOTOS/Shooting 2/RAW/autre.NEF", "2026-07-01");
        put(&b.root, "MARIAGES/Stella/PHOTOS/Shooting 1/RAW/m.NEF", "2026-07-01");
        put(&b.root, "CLIENTS/Ama/PHOTOS/Shooting 1/pas concerné/x.NEF", "2026-07-01");
        let before = tree(&b.root);
        let mut more = yes.clone();
        more.moves.extend([
            pair("MARIAGES/Stella/PHOTOS/Shooting 1", "CLIENTS/Awa/PHOTOS/Shooting 8"),
            pair("CLIENTS/Ama/PHOTOS/Shooting 1", "CLIENTS/Awa/PHOTOS/Shooting 9"),
            pair(THREE, "CLIENTS/Awa/PHOTOS/../Shooting 9"),
        ]);
        let r = apply(None, &b.store, &b.root, &[more], "").unwrap();
        assert_eq!((r.done, r.failed.len()), (1, 4), "{r:?}");
        assert_eq!(projects::load(&abs(&b.root, TWO)).unwrap().client, "Awa K", "la fiche d'un refusé ne change pas");
        undo(None, &b.store, &b.root, "").unwrap();
        assert_eq!(tree(&b.root), before);

        // Coupure à chaque ligne du journal : tout revient, ou tout peut être repris.
        fs::remove_dir_all(abs(&b.root, "CLIENTS/Awa/PHOTOS/Shooting 2")).unwrap();
        let before = tree(&b.root);
        for cut in 0..8 {
            CRASH.with(|c| c.set(Some(cut)));
            let cutoff = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| apply(None, &b.store, &b.root, std::slice::from_ref(&yes), "")));
            CRASH.with(|c| c.set(None));
            if cutoff.is_ok() {
                assert!(cut > 3);
            }
            assert!(load_state(&b.store, &b.root).unwrap().runs.iter().any(|r| !r.undone), "annulable après la coupure {cut}");
            let u = undo(None, &b.store, &b.root, "").unwrap();
            assert!(u.failed.is_empty() && u.missing.is_empty(), "coupure {cut} : {u:?}");
            assert_eq!(tree(&b.root), before, "coupure {cut}");
        }
    }

    #[test]
    fn a_wedding_a_namesake_or_a_refused_face_is_never_ticked() {
        let b = bench("reunir-monde");
        b.shoot(ONE, "2026-02-01", 6, &|i| vec![face(1, i, 1, 0.0)]);
        b.shoot(TWO, "2026-02-02", 6, &|i| vec![face(1, i + 7, 1, 0.0)]);
        // Un mariage rangé chez les clients, sans fiche : elle est partout, avec des invités.
        let party = "CLIENTS/Awa M/PHOTOS/Shooting 1";
        b.shoot(party, "2026-02-03", 20, &|i| vec![face(1, i + 11, 1, 0.0), face(4 + i % 5, i, 4 + i % 5, 0.0)]);
        // Un couple : l'autre est sur plus de la moitié.
        let two = "CLIENTS/Awa et lui/PHOTOS/Shooting 1";
        b.shoot(two, "2026-02-04", 10, &|i| if i < 7 { vec![face(1, i + 19, 1, 0.0), face(12, i, 12, 0.0)] } else { vec![face(1, i + 19, 1, 0.0)] });
        let id = people::call(&b.db, &b.find()[0].id, "Awa");
        assert!(b.why(party).contains("beaucoup de monde"), "{}", b.why(party));
        assert!(b.why(two).contains("autre personne"), "{}", b.why(two));
        assert_eq!(b.why(TWO), "");

        // Un dossier à ce nom existe, mais je n'y ai pas vu ce visage : peut-être une autre Zoé.
        put(&b.root, "CLIENTS/Zoé/VIDEOS/Tournage 1/RUSHES/C0001.MP4", "2026-01-01");
        let f = b.find().into_iter().find(|f| f.id == id).unwrap();
        let pl = b.plan(&f, "Zoé", "client", &[TWO]);
        assert_eq!((pl.exists, pl.unseen, pl.other), (true, true, false));
        assert!(!b.plan(&f, "Awa", "client", &[TWO]).unseen, "ici, son visage a été vu");
        assert!(!b.plan(&f, "Nouvelle", "client", &[TWO]).unseen);

        // « Ce n'est pas Awa » a déjà été répondu : on ne le propose plus.
        let cousin = "CLIENTS/Cousine/PHOTOS/Shooting 1";
        b.shoot(cousin, "2026-02-05", 4, &|i| vec![face(13, i, 1, 0.65)]);
        assert!(b.why(cousin).contains("ressemble"));
        people::refuse(&b.db, &abs(&b.root, &format!("{cousin}/RAW/{}_0.NEF", cousin.replace(['/', ' '], "_"))), &id);
        assert!(b.find().iter().all(|f| f.rows.iter().all(|r| r.rel != cousin)));
    }

    #[test]
    fn a_cut_move_is_told_once_and_finished() {
        let b = bench("reunir-suite");
        b.shoot(ONE, "2026-02-01", 4, &|i| vec![face(1, i, 1, 0.0)]);
        b.shoot(TWO, "2026-05-01", 4, &|i| vec![face(1, i + 7, 1, 0.0)]);
        b.shoot(THREE, "2026-06-01", 4, &|i| vec![face(1, i + 13, 1, 0.0)]);
        b.sheet(TWO, sheet("two", "Awa K", "client", "2026-05-01"));
        b.sheet(THREE, sheet("three", "Dimanche", "perso", "2026-06-01"));
        let yes = Yes { name: "Awa".into(), category: "client".into(), moves: b.plan(&b.find()[0], "Awa", "client", &[ONE, TWO, THREE]).moves };
        let before = tree(&b.root);
        let roots = [b.root.clone()];
        let mut told = HashSet::new();
        for cut in 0..8 {
            CRASH.with(|c| c.set(Some(cut)));
            let cutoff = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| apply(None, &b.store, &b.root, std::slice::from_ref(&yes), "")));
            CRASH.with(|c| c.set(None));
            // Après un vrai redémarrage, les verrous sont neufs.
            state_lock(&b.root).clear_poison();
            let l = cuts(&b.store, &roots);
            if cutoff.is_ok() {
                assert!(l.is_empty(), "rien à dire quand tout est allé au bout");
            }
            let gone: Vec<&str> = [(TWO, "CLIENTS/Awa K"), (THREE, "MODELES/Studio dimanche")].iter().filter(|x| !b.has(x.0)).map(|x| x.1).collect();
            if cutoff.is_err() {
                assert_eq!(l.iter().map(|c| c.moves.len()).sum::<usize>(), gone.len(), "coupure {cut}");
                assert!(l.iter().all(|c| c.last));
                told.insert(gone.len());
            }
            assert!(gone.iter().all(|d| !b.has(d)), "dossiers vides retirés, coupure {cut}");
            if b.has(THREE) {
                assert_eq!(projects::load(&abs(&b.root, THREE)).unwrap().client, "Dimanche", "pas encore parti : sa fiche revient");
            }
            people::moved(&b.db, &b.vs, &l.iter().flat_map(|c| c.moves.clone()).collect::<Vec<_>>()).unwrap();
            assert!(cuts(&b.store, &roots).is_empty(), "dit une seule fois");
            if gone.is_empty() {
                assert!(undo(None, &b.store, &b.root, "").is_err(), "rien n'a bougé : rien à annuler");
            } else {
                let u = undo(None, &b.store, &b.root, "").unwrap();
                people::moved(&b.db, &b.vs, &u.moves).unwrap();
            }
            assert_eq!(tree(&b.root), before, "coupure {cut}");
            assert_eq!(b.find()[0].rows.len(), 3, "les visages ont suivi, coupure {cut}");
        }
        assert!(told.contains(&0) && told.contains(&1), "{told:?}");
    }

    #[test]
    fn a_refused_move_leaves_no_empty_folder() {
        let b = bench("reunir-refus");
        b.shoot(TWO, "2026-05-01", 4, &|i| vec![face(1, i, 1, 0.0)]);
        write_sidecar(&b.root, &Sidecar { convention: true, last_run: 1, version: 1 });
        let before = tree(&b.root);
        // Nom trop long : le système refuse, comme Windows pour un dossier ouvert ailleurs.
        let yes = |to: String| Yes { name: "Awa".into(), category: "perso".into(), moves: vec![pair(TWO, &to)] };
        let r = apply(None, &b.store, &b.root, &[yes(format!("MODELES/Awa/PHOTOS/Shooting 1 {}", "x".repeat(300)))], "").unwrap();
        assert_eq!((r.done, r.failed.len()), (0, 1));
        assert_eq!(tree(&b.root), before);
        // Ce disque a été rangé sur un autre ordinateur : annuler ici ne lui enlève pas « rangé ».
        apply(None, &b.store, &b.root, &[yes("MODELES/Awa/PHOTOS/Shooting 1".into())], "").unwrap();
        undo(None, &b.store, &b.root, "").unwrap();
        assert_eq!(tree(&b.root), before);
        assert!(follows_convention(&b.root));
    }

    #[test]
    fn a_moved_shoot_goes_back_to_its_own_archive_copy() {
        let b = bench("reunir-archive");
        b.shoot(TWO, "2026-05-01", 4, &|i| vec![face(1, i, 1, 0.0)]);
        b.sheet(TWO, sheet("two", "Awa K", "client", "2026-05-01"));
        let arch = b.root.with_file_name("archive");
        fs::create_dir_all(&arch).unwrap();
        drives::tests::register_named(&arch, "archive");
        projects::archive(None, &abs(&b.root, TWO), &arch).unwrap();
        let new = "CLIENTS/Awa/PHOTOS/Shooting 2";
        let r = apply(None, &b.store, &b.root, &[Yes { name: "Awa".into(), category: "client".into(), moves: vec![pair(TWO, new)] }], "").unwrap();
        assert_eq!((r.done, r.archived), (1, 1));
        // Écrit sur Windows, relu ici.
        let mut p = projects::load(&abs(&b.root, new)).unwrap();
        p.archive_path = format!("E:\\{}", TWO.replace('/', "\\"));
        b.sheet(new, p);
        let rep = projects::archive(None, &abs(&b.root, new), &arch).unwrap();
        assert_eq!((rep.copied, rep.failed.len()), (0, 0), "{:?}", rep.failed);
        assert!(!abs(&arch, "CLIENTS/Awa").exists() && abs(&arch, TWO).is_dir(), "pas de deuxième copie");
    }

    #[test]
    fn the_disk_plan_is_kept() {
        let b = bench("reunir-plan");
        b.shoot(ONE, "2026-02-01", 4, &|i| vec![face(1, i, 1, 0.0)]);
        b.shoot(TWO, "2026-05-01", 4, &|i| vec![face(1, i + 7, 1, 0.0)]);
        let yes = |to: &str| Yes { name: "Awa".into(), category: "client".into(), moves: vec![pair(TWO, to)] };
        let mut st = State { version: STATE_VERSION, phase: "applied".into(), ..Default::default() };
        save_state(&b.store, &b.root, &st).unwrap();
        apply(None, &b.store, &b.root, &[yes("CLIENTS/Awa/PHOTOS/Shooting 2")], "").unwrap();
        undo(None, &b.store, &b.root, "").unwrap();
        assert_eq!(load_state(&b.store, &b.root).unwrap().phase, "applied");
        st.phase = "applying".into();
        save_state(&b.store, &b.root, &st).unwrap();
        assert!(apply(None, &b.store, &b.root, &[yes("CLIENTS/Awa/PHOTOS/Shooting 2")], "").is_err(), "un rangement en cours passe d'abord");
        assert!(b.has(TWO));
    }
}

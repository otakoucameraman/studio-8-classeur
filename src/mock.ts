// Données fictives pour travailler sur l'interface dans un navigateur, hors application.
import { type Design, fileUrl } from "./api";
import { exportFolderPath, isExportFolder, projectPath } from "./ui";
const DAY = 86_400_000;
const now = Date.now();
const layout = {
  photos: "PHOTOS", videos: "VIDEOS",
  categories: [
    { key: "perso", folder: "MODELES", prefix: "Projet" },
    { key: "client", folder: "CLIENTS", prefix: "Client" },
    { key: "mariage", folder: "MARIAGES", prefix: "Mariage" },
    { key: "evenement", folder: "EVENEMENTS", prefix: "Evenement" },
  ],
  // Rangement par nom : CLIENTS/Awa/PHOTOS/Shooting 1/RAW, retouches dans JPEG et TIF, juste à côté.
  tree: "nom", version: 5, weekly: false, placeholders: 0, rawInRoot: false,
  photoSubdirs: ["RAW", "SELECTION", "TIF", "JPEG"],
  videoSubdirs: ["RUSHES", "MONTAGE", "EXPORTS"],
  photoExports: "PHOTOS RETOUCHEES", videoExports: "VIDEOS EXPORTEES",
};
const volumes = [
  { name: "Baladeur 1", path: "/Volumes/Baladeur 1", isCard: false, config: { id: "b1", name: "Baladeur 1", role: "baladeur", layout, created: now } },
  { name: "Kobayashi", path: "/Volumes/Kobayashi", isCard: false, config: { id: "k", name: "Kobayashi", role: "archive", layout, created: now } },
  { name: "NIKON Z 6_2", path: "/Volumes/NIKON Z 6_2", isCard: true, config: null },
];
// Sauvegarde progressive. ?sauvegarde : deux passages déjà faits ; ?sauvegarde=coupee : le dernier n'est pas allé au bout ; ?sauvegarde=echec : deux éléments pas copiés.
const passage = (id: string, date: number, n: number, changed: number, moved: number, complete = true) => ({ id, date, files: 31_204, bytes: 1.18e12, new: n, changed, moved, gone: 0, copied: n * 38e6, ms: 9e6, complete, bad: 0 });
const sauvegarde = (id: string, name: string, source: string, archive: string, runs: ReturnType<typeof passage>[]) => ({ home: `${archive}/SAUVEGARDES STUDIO 8/${name}`, archive, id, name, source, open: false, running: false, runs });
const sauves = location.search.includes("sauvegarde") ? [sauvegarde("b1", "Baladeur 1", "/Volumes/Baladeur 1", "/Volumes/Kobayashi", [passage("2026-12-20 19h12", now - 12 * DAY, 30_790, 0, 0), passage("2026-12-29 21h05", now - 4 * DAY, 414, 12, 2140)])] : [];
if (location.search.includes("sauvegarde=coupee")) sauves[0].open = true;
if (location.search.includes("sauvegarde=echec")) sauves[0].runs[1].bad = 2;
let sauveStop = "";
const colors = ["red", "yellow", "green", "blue", "purple", null, null, null, null, null];
function entries(dir: string) {
  return Array.from({ length: 240 }, (_, i) => {
    const video = i % 23 === 7;
    const n = String(1200 + i).padStart(4, "0");
    const ext = video ? "mov" : i % 9 === 0 ? "jpg" : "nef";
    return {
      path: `${dir}/DSC_${n}.${ext.toUpperCase()}`, name: `DSC_${n}.${ext.toUpperCase()}`, dir, ext,
      kind: video ? "video" : ext === "jpg" ? "image" : "raw", size: video ? 812e6 : 28e6 + (i % 7) * 1e6,
      mtime: now - (240 - i) * 60_000, rating: i % 17 === 3 ? -1 : (i * 7) % 6 === 0 ? (i % 5) + 1 : 0,
      label: colors[i % colors.length],
      keywords: i % 11 === 2 ? ["Mariage", "Détails"] : i % 13 === 4 ? ["Portrait"] : i % 19 === 5 ? ["Mariage", "Famille"] : [],
    };
  });
}
// « Par mois » : quatorze mois, et « Archive 2 » débranchée. « ?beaucoup » : 10 000 photos dans chaque mois.
const gens: [string, string, string][] = [["client", "Awa", "CLIENTS"], ["client", "Fatou", "CLIENTS"], ["perso", "Binta", "MODELES"], ["perso", "Lyne", "MODELES"], ["mariage", "Stella et Marc", "MARIAGES"], ["evenement", "Gala de fin d'année", "EVENEMENTS"]];
const moisIds = Array.from({ length: 14 }, (_, i) => { const d = new Date(new Date().getFullYear(), new Date().getMonth() - i, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; });
let moisVus = !location.search.includes("neuf"), moisStop = false;
const parMois = (id: string) => {
  const k = id === "sans-date" ? 3 : moisIds.indexOf(id), n = location.search.includes("beaucoup") ? 2000 : 24 + (k % 4) * 8;
  return gens.filter((_, i) => id === "sans-date" ? i === 2 : (i + k) % 3 !== 0).flatMap(([, who, dir], g) => {
    const d = `/Volumes/${g % 2 ? "Kobayashi" : "Baladeur 1"}/${dir}/${who}/PHOTOS/Shooting 1/RAW`, un = entries(d);
    return Array.from({ length: n }, (_, i) => { const e = un[i % un.length], name = i < un.length ? e.name : `LOT${Math.floor(i / un.length)}_${e.name}`; return { ...e, name, path: `${d}/${name}`, who, byFile: id === "sans-date" ? false : i % 15 === 4, copies: i % 3 ? [] : ["Archive 2"], onArchive: i === 1, mtime: +new Date(+id.slice(0, 4) || 1980, (+id.slice(5) || 1) - 1, 12, 10, i % 60) }; });
  });
};
function vueMois() {
  if (!moisVus) return { months: [], people: [], unread: ["Baladeur 1", "Kobayashi"] };
  const months = [...moisIds, "sans-date"].map((id, k) => {
    const l = parMois(id), absent = k === 1 || k > 10, names = gens.map(([, n], g): [string, number, number, string | null] => { const s = l.filter((x) => x.who === n); return [n, s.length, absent && g === 1 ? 12 : 0, s[0]?.path ?? null]; }).filter((x) => x[1]);
    return { id, photos: l.filter((x) => x.kind !== "video").length, videos: l.filter((x) => x.kind === "video").length, byFile: l.filter((x) => x.byFile).length, names,
      covers: names.slice(0, 4).map(([, , , p]) => p!), off: absent ? [{ id: "a2", disk: "Archive 2", count: 120 + k }] : [] };
  });
  return { months, unread: [], people: [...gens, ["client", "Mireille", "CLIENTS"], ["client", "Zoé", "CLIENTS"]].map(([cat, name, dir], i) => ({
    cat, name, photos: i < 6 ? 180 + i * 41 : i === 6 ? 320 : 0, videos: i < 6 ? 4 : 0, cover: i < 6 ? `/Volumes/Baladeur 1/${dir}/${name}/PHOTOS/Shooting 1/RAW/DSC_1200.JPG` : null,
    places: i === 6 ? [{ path: "", disk: "Archive 2" }] : [{ path: `/Volumes/Baladeur 1/${dir}/${name}`, disk: "Baladeur 1" }, ...(i === 0 ? [{ path: `/Volumes/Kobayashi/${dir}/${name}`, disk: "Kobayashi" }] : [])],
  })).sort((a, b) => a.name.localeCompare(b.name, "fr")) };
}
// Personnes et décors fictifs : un rond de couleur pour visage.
const face = (c: string) => "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="${c}"/><circle cx="48" cy="40" r="19" fill="#fff8"/><ellipse cx="48" cy="92" rx="34" ry="30" fill="#fff8"/></svg>`);
const card = (n: number, id: string, name: string | null, c: string) => ({ n, id, name, face: c ? face(c) : null, also: [] as number[] });
const who = {
  persons: [card(0, "n1", "Awa", "#8d6e63"), card(1, "c2", null, "#5c6bc0"), card(2, "c3", null, "#26a69a"), card(3, "c4", null, "#ab47bc"), card(4, "c5", null, "#c0a35c")],
  places: [card(0, "c11", null, ""), card(1, "c12", null, ""), card(2, "c13", null, "")],
  asks: [{ kind: "p", a: "c2", b: "c3" }],
};
const hint = (x: { n: number; name: string | null; face: string | null }) => (x.name || !x.face ? null : ([null, "Fatou", "Mireille", "Awa"][x.n] ?? null));
function people(paths: string[], only = -1) {
  const photos: Record<string, [string[], string | null]> = {};
  const find = (l: typeof who.persons, n: number) => l.find((x) => x.n === n || x.also.includes(n))!.id;
  const nth = (i: number) => (only >= 0 ? only : i === 3 ? 4 : [0, 0, 1, 0, 2, 3][Math.floor(i / 7) % 6]);
  paths.forEach((p, i) => { photos[p] = [i % 19 === 5 ? [] : [find(who.persons, nth(i))], find(who.places, Math.floor(i / 30) % 3)]; });
  const list = (l: typeof who.persons, of: (v: [string[], string | null]) => (string | null)[]) => l.map((x) => {
    const on = Object.entries(photos).filter(([, v]) => of(v).includes(x.id));
    return { id: x.id, name: x.name, hint: hint(x), face: x.face, count: on.length, cover: on[0]?.[0] ?? "" };
  }).filter((x) => x.count).sort((a, b) => b.count - a.count);
  return { persons: list(who.persons, (v) => v[0]), places: list(who.places, (v) => [v[1]]), photos, asks: who.asks, unread: 1 };
}
// Dossiers déjà regardés ; « ?neuf » : rien n'a encore été cherché sur les disques.
let looked = !location.search.includes("neuf");
const seenDirs = [["Baladeur 1", "PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre", 60], ["Kobayashi", "PHOTOS/MARIAGES/2025/Mariage Awa & Koffi", 240], ["Kobayashi", "PHOTOS/PERSO/2025/Plage", 14], ["Archive 2", "PHOTOS/CLIENTS/2023/Studio Awa", 40]] as const;
function whereIs(id: string) {
  const c = who.persons.find((x) => x.id === id);
  const folders = seenDirs.map(([disk, rel, n]) => {
    const path = `/Volumes/${disk}/${rel}`, off = disk === "Archive 2", list = entries(path).slice(0, n).filter((e) => e.kind !== "video"), ph = people(entries(path).map((e) => e.path)).photos;
    const mine = list.filter((e) => ph[e.path][0].includes(id));
    return { path: off ? "" : path, disk, rel, count: mine.length, cover: off ? "" : mine[0]?.path ?? "", names: mine.map((e) => e.name) };
  }).filter((f) => f.count && looked);
  return { id, name: c?.name ?? null, folders, photos: folders.reduce((n, f) => n + f.count, 0), moved: 0 };
}
// « Réunir par personne » : Awa dans trois dossiers, et un visage sans nom dans deux.
let together = false, cutTold = 0;
const apart = () => {
  const row = (rel: string, date: string, photos: number, why = "", client = "") => ({ rel, date, photos, why, client, cover: entries("/Volumes/Baladeur 1/" + rel)[photos % 5].path });
  const one = (n: number, category: string, rows: ReturnType<typeof row>[]) => { const c = who.persons.find((x) => x.n === n); return { id: c?.id ?? "", name: c?.name ?? null, hint: c ? hint(c) : null, face: c?.face ?? null, root: "/Volumes/Baladeur 1", drive: "Baladeur 1", category, rows }; };
  return [
    one(0, "client", [row("CLIENTS/Awa/PHOTOS/Shooting 1", "2026-02-14", 86), row("MODELES/Awa K/PHOTOS/Shooting 1", "2026-05-03", 124), row("CLIENTS/Marque Soleil/PHOTOS/Shooting 2", "2026-09-20", 41, "« Marque Soleil » contient aussi d'autres personnes : c'est peut-être une marque.", "Marque Soleil")]),
    one(1, "perso", [row("MODELES/Fatou/PHOTOS/Shooting 1", "2026-03-08", 60), row("MODELES/Studio dimanche/PHOTOS/Shooting 1", "2026-06-21", 75, "Ce dossier porte un autre nom, « Studio dimanche » : c'est peut-être votre client.")]),
  ].filter((x) => x.id);
};
const CAMERAS = ["NIKON Z 6_2", "SONY ILCE-7M4"];
const LENSES = ["NIKKOR Z 24-70mm f/4 S", "NIKKOR Z 50mm f/1.8 S", "FE 70-200mm F2.8 GM OSS II"];
function shotOf(path: string) {
  let h = 0;
  for (const c of path) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const n = parseInt(/(\d+)\.[^.]+$/.exec(path)?.[1] ?? "0", 10);
  const lens = h % 3;
  const focal = [[24, 50], [50, 50], [85, 200]][lens][h % 2];
  // Une série sur trois est une rafale (6 vues à 0,6 s d'écart) : pratique pour voir les piles.
  const m = n % 300, g = Math.floor(m / 6), burst = g % 3 === 0;
  const t = new Date(now - (300 - (burst ? g * 6 : m)) * 47_000 + (burst ? (m % 6) * 600 : 0));
  const pad = (x: number) => String(x).padStart(2, "0");
  return {
    camera: CAMERAS[lens === 2 ? 1 : (h >> 3) % 2], lens: LENSES[lens], iso: [100, 200, 400, 800, 1600, 3200, 6400][(h >> 5) % 7],
    focal, aperture: [1.8, 2.8, 4, 5.6][(h >> 7) % 4], shutter: ["1/125", "1/250", "1/500", "1/1000"][(h >> 9) % 4],
    shutterSec: [1 / 125, 1 / 250, 1 / 500, 1 / 1000][(h >> 9) % 4], bias: [0, 0, -0.6666667, 1][(h >> 11) % 4], make: lens === 2 ? "SONY" : "NIKON CORPORATION", program: "Manuel", metering: "Matricielle",
    flash: h % 5 ? "Non déclenché" : "Déclenché", wb: "Auto", gps: false, width: h % 3 ? 6000 : 4000, height: h % 3 ? 4000 : 6000,
    taken: `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`,
  };
}
function project(i: number, name: string, category: string, ageDays: number, deadline: number | null, status: string, touched: boolean, media = "photo") {
  const created = now - ageDays * DAY;
  return {
    id: "p" + i, name, client: name.split(" ").pop(), category, media, created, shootDate: new Date(created).toISOString().slice(0, 10),
    deadlineDays: deadline, status, deliveredAt: status === "livre" ? now - DAY : null, lastActivity: touched ? now - DAY / 3 : created,
    archivedAt: null, archivePath: "", notes: "", deliverCount: category === "perso" ? null : [8, 60, 10, 60, 15, null][i - 1] ?? null, assignee: ["Awa", "Kader", "", "Kader", "Awa", ""][i - 1] ?? "", path: ["/Volumes/Baladeur 1", ...projectPath("2026-12-12", name, layout, category, media === "video")].join("/"),
    drivePath: "/Volumes/Baladeur 1", driveName: "Baladeur 1", lastFileChange: created, fileCount: 300 + i * 41,
  };
}
const projects = [
  project(1, "Shooting studio Awa", "client", 9, 7, "retouche", true),
  project(2, "Mariage Kouamé & Ama", "mariage", 12, 30, "tri", true),
  project(3, "Portrait corporate Orange CI", "client", 3, 7, "tri", false),
  project(4, "Mariage Kouamé & Ama", "mariage", 12, 30, "tri", false, "video"),
  project(5, "Lookbook Maison Adjoa", "client", 6, 14, "a_livrer", true),
  project(6, "Série Abidjan la nuit", "perso", 4, null, "tri", true),
  project(7, "Anniversaire Koffi", "client", 15, 7, "livre", true),
];
(projects[0] as Record<string, unknown>).gallery = { id: "k7Qm2xPa9TzR4wHn", url: "https://planche-selection.studio8.workers.dev/g/k7Qm2xPa9TzR4wHn", published: now - 2 * DAY, count: 86, pin: "4821", expires: now + 58 * DAY, files: Object.fromEntries(Array.from({ length: 86 }, (_, i) => [`DSC_${1200 + i}.jpg`, `DSC_${1200 + i}.NEF`])), appliedAt: null, appliedCount: 0 };
const mockSpaces = { every: 3, gift: "5 photos offertes", phone: "", list: [{ slug: "awa-kone-k7mq2x", url: "https://sixtine-studio-8.studio8.workers.dev/awa-kone-k7mq2x", name: "Awa Koné", visits: 2, at: Date.now() - 30 * 86400000 }, { slug: "awa-toure-p3xw8n", url: "https://sixtine-studio-8.studio8.workers.dev/awa-toure-p3xw8n", name: "Awa Touré", visits: 1, at: Date.now() - 90 * 86400000 }] };
const freeAlbums = new Map<string, Record<string, unknown>>();
function source() {
  const out = [];
  const base = new Date(); base.setHours(9, 0, 0, 0);
  for (let d = 2; d >= 0; d--) {
    const count = d === 0 ? 180 : d === 1 ? 64 : 22;
    for (let i = 0; i < count; i++) {
      const t = new Date(base.getTime() - d * DAY + (i / count) * 9 * 3600_000 + (d === 0 ? 5 * 3600_000 : 0));
      const video = i % 30 === 5;
      const n = String(3000 + out.length).padStart(4, "0");
      const pad = (x: number) => String(x).padStart(2, "0");
      out.push({
        path: `/Volumes/NIKON Z 6_2/DCIM/100NCZ_6/DSC_${n}.${video ? "MOV" : "NEF"}`, name: `DSC_${n}.${video ? "MOV" : "NEF"}`,
        kind: video ? "video" : "raw", size: video ? 9e8 : 3e7, mtime: t.getTime(),
        taken: video ? null : `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}:00`,
      });
    }
  }
  return out;
}

let settings: unknown = null;

// ---- Clients et dossiers à part (démo de drives.rs / projects.rs) ----
type Proj = (typeof projects)[number];
type Req = { drive: string; category: string; name: string; date: string; paths: string[]; photo: boolean; video: boolean };
/** Dossier d'une séance (« Shooting 1 », « Awa - 12 décembre ») : photos ou rushes dedans. */
const isShoot = (p: string) => /\/(Shooting|Tournage) \d+$/.test(p) || / - \d{2} [a-zéû]+$/.test(p) || projects.some((x) => x.path === p);
/** Vieux projets de la démo où il reste des retouches : le lookbook (04_LIVRAISON), et le dossier « PHOTO RETOUCHE ». */
const rescued = new Set<string>();
const oldExports = (dir: string): string[] => {
  const look = projects[4].path + "/04_LIVRAISON";
  const all = [look, "/Volumes/Baladeur 1/PHOTO RETOUCHE"].filter((x) => !rescued.has(x));
  return all.filter((x) => x === dir || x.startsWith(dir + "/"));
};
const workDirs = (p: string) => [...(p.includes("/VIDEOS/") ? layout.videoSubdirs : layout.photoSubdirs), ...oldExports(p).filter((x) => x !== p).map((x) => x.split("/").pop()!)];
const clientDir = (r: Req, video: boolean) => [r.drive, ...projectPath(r.date, r.name, layout, r.category, video)].join("/");
const exportDir = (p: Proj) => `${p.path}/${p.media === "video" ? "EXPORTS" : "JPEG"}`;
function ensureClient(r: Req, video: boolean): string {
  const path = clientDir(r, video);
  if (!projects.some((x) => x.path === path)) projects.unshift({
    ...project(projects.length + 1, r.name.trim(), r.category, 0, null, "tri", false, video ? "video" : "photo"),
    id: `c-${r.category}-${r.name.trim()}-${r.date}`, path, client: r.name.trim(), shootDate: r.date, fileCount: 0, deliverCount: null, assignee: "", drivePath: r.drive, driveName: r.drive.split("/").pop()!,
  });
  return path;
}
/** Contenu fictif des dossiers donnés à un client : un dossier au nom « retouche » ne contient que des retouches. */
function assignReport(r: Req) {
  const dirs = r.paths.filter((p) => !/\.[a-z0-9]{2,4}$/i.test(p)), files = r.paths.filter((p) => !dirs.includes(p));
  const isVideo = (p: string) => /\.(mov|mp4|mxf)$/i.test(p);
  const ret = dirs.filter((p) => isExportFolder(p.split("/").pop()!));
  const raw = dirs.length - ret.length;
  const photos = raw * 342 + files.filter((p) => !isVideo(p)).length, videos = raw * 18 + files.filter(isVideo).length, retouched = raw * 12 + ret.length * 96;
  const copy = !r.paths.every((p) => p.startsWith(r.drive + "/"));
  const exp = (video: boolean) => [r.drive, ...exportFolderPath(r.date, r.name, layout, video, r.category)].join("/");
  const photoDir = photos ? clientDir(r, false) : null, videoDir = videos ? clientDir(r, true) : null;
  return {
    photos, videos, retouched, others: raw, bytes: photos * 28e6 + videos * 640e6 + retouched * 9e6, copy, photoDir, videoDir,
    photoExports: retouched ? exp(false) : null, videoExports: null as string | null,
    moves: copy ? [] : r.paths.map((p) => [p, `${photoDir ?? videoDir ?? exp(false)}/${p.split("/").pop()}`]), failed: [] as [string, string][],
  };
}

// Petit bus d'événements pour la démo (remplace ceux de l'application).
const bus = new Map<string, Set<(p: unknown) => void>>();
export function mockListen(event: string, cb: (p: unknown) => void): () => void {
  const set = bus.get(event) ?? bus.set(event, new Set()).get(event)!;
  set.add(cb);
  return () => set.delete(cb);
}
function emit(event: string, p: unknown) { bus.get(event)?.forEach((cb) => cb(p)); }
let tetherTimer: number | null = null;
let tetherN = 0;
let tetherShot: ((n: number) => void) | null = null;
let liveTimer: number | null = null;
function stopMockTether() {
  if (tetherTimer !== null) clearInterval(tetherTimer);
  if (liveTimer !== null) clearInterval(liveTimer);
  tetherTimer = liveTimer = null; tetherN = 0; tetherShot = null;
}
// Réglages d'un Sony A1 II fictif.
const camSettings = [
  { key: "iso", label: "ISO", value: "200", choices: ["Auto", "100", "200", "400", "800", "1600", "3200", "6400"], readonly: false },
  { key: "shutter", label: "Vitesse", value: "1/250", choices: ["1/60", "1/125", "1/160", "1/200", "1/250", "1/500", "1/1000"], readonly: false },
  { key: "aperture", label: "Ouverture", value: "f/5.6", choices: ["f/1.4", "f/2", "f/2.8", "f/4", "f/5.6", "f/8", "f/11"], readonly: false },
  { key: "wb", label: "Balance des blancs", value: "Flash", choices: ["Auto", "Lumière du jour", "Ombre", "Nuageux", "Tungstène", "Flash", "Kelvin"], readonly: false },
  { key: "exposure", label: "Correction d'exposition", value: "0", choices: ["-2", "-1.7", "-1.3", "-1", "-0.7", "-0.3", "0", "+0.3", "+0.7", "+1", "+1.3", "+1.7", "+2"], readonly: false },
  { key: "quality", label: "Qualité", value: "RAW + JPEG", choices: ["RAW", "RAW + JPEG", "JPEG Extra fine"], readonly: false },
  { key: "focus", label: "Mise au point", value: "AF-S", choices: ["AF-S", "AF-C", "MF"], readonly: true },
  { key: "drive", label: "Mode d'entraînement", value: "Vue par vue", choices: ["Vue par vue", "Rafale lente", "Rafale rapide", "Retardateur 2 s"], readonly: false },
];
// Visée en direct fictive : une image JPEG qui bouge un peu.
let liveCanvas: HTMLCanvasElement | null = null;
function liveFrame() {
  const c = liveCanvas ??= Object.assign(document.createElement("canvas"), { width: 960, height: 640 });
  const g = c.getContext("2d")!;
  const t = Date.now() / 1000;
  const grad = g.createLinearGradient(0, 0, 960, 640);
  grad.addColorStop(0, "#5b6f86"); grad.addColorStop(1, "#1d2430");
  g.fillStyle = grad; g.fillRect(0, 0, 960, 640);
  g.fillStyle = "rgba(255,235,210,.75)";
  g.beginPath(); g.arc(480 + Math.sin(t) * 60, 280 + Math.cos(t * 1.3) * 18, 110, 0, Math.PI * 2); g.fill();
  g.fillStyle = "rgba(0,0,0,.3)"; g.fillRect(0, 470, 960, 170);
  // ?flash : visée presque noire, comme un appareil qui simule l'exposition du flash ; ?noir : capuchon.
  const q = location.search, k = q.includes("noir") ? 1 : q.includes("flash") ? 0.94 : 0;
  g.fillStyle = `rgba(0,0,0,${k})`; g.fillRect(0, 0, 960, 640);
  return { data: c.toDataURL("image/jpeg", 0.7), w: 960, h: 640, light: Math.round(220 * (1 - k)) };
}
let mockConfirm: (() => void) | null = null;
/** Dernière recherche des personnes d'une carte : une nouvelle arrête la précédente. */
let splitTurn = 0;
async function fakeProgress(job: string, total: number, ms: number) {
  for (let i = 1; i <= total; i += Math.max(1, Math.round(total / 20))) {
    await new Promise((r) => setTimeout(r, ms / 20));
    emit("copy-progress", { done: i, total, name: `DSC_${3000 + i}.NEF`, job });
  }
}

const rapports: { kind: unknown; last: number; n: number; envoye: boolean; texte: string }[] = location.search.includes("rapports") ? [{ kind: "tache", last: now - 3600_000, n: 3, envoye: false, texte: JSON.stringify({ sig: "3f0a91c27be45d18", kind: "tache", app: "0.1.80", os: "windows", osv: "10.0.19045-x86_64", ecran: "trier", cmd: "export_jpeg", message: "impossible d'écrire [chemin] : espace insuffisant (os error 112)", stack: "", actions: ["list_folder|4", "set_meta|12", "export_jpeg"], n: 3, first: now - 7200_000, last: now - 3600_000 }, null, 2) }] : [];
export async function mock(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 60));
  switch (cmd) {
    case "list_folder": return entries(String(args.path));
    case "list_all": {
      const p = String(args.path);
      // Dossier d'une séance (« Awa - 12 décembre ») : photos directement dedans + dossiers de travail.
      const shoot = isShoot(p) ? workDirs(p) : null;
      const dirs = (/^\/Volumes\/[^/]+$/.test(p) ? ["PHOTOS", "VIDEOS", "PHOTOS RETOUCHEES", "PHOTO RETOUCHE", "Copie Stella"].filter((n) => !rescued.has(`${p}/${n}`)) : shoot ?? ["Capture", "Selects", "Output"]).map((n) => ({ name: n, path: `${p}/${n}`, isDir: true, ext: "", kind: null, size: 0, mtime: Date.now() - 864e5, rating: 0, label: null, keywords: [] }));
      const files = (entries(p) as Array<Record<string, unknown>>).map((e) => ({ ...e, isDir: false }));
      const other = [["Contrat client.pdf", "pdf", 240e3], ["Musique intro.mp3", "mp3", 6e6], ["Notes tournage.txt", "txt", 2e3]].map(([n, x, s]) => ({ name: n, path: `${p}/${n}`, isDir: false, ext: x, kind: null, size: s, mtime: Date.now() - 3600e3, rating: 0, label: null, keywords: [] }));
      return [...dirs, ...files, ...other];
    }
    case "open_default": return null;
    case "c1_open": return null;
    case "list_dirs": if (/^\/Volumes\/[^/]+$/.test(String(args.path))) return ["CLIENT", "LIVRAISON CLIENTS", "PHOTO RETOUCHE", "PROJÀET PERSO", "SEDJRAU", "VIDEO", "WEDDING", "7 jours"].map((n) => ({ name: n, path: `${args.path}/${n}` }));
      if (isShoot(String(args.path))) return workDirs(String(args.path)).map((n) => ({ name: n, path: `${args.path}/${n}` }));
      return ["Capture", "Selects", "Output"].map((n) => ({ name: n, path: `${args.path}/${n}` }));
    case "home_dirs": return [{ name: "Accueil", path: "/Users/moi" }, { name: "Images", path: "/Users/moi/Pictures" }];
    case "volumes": return volumes;
    case "sauvegarde_list": return structuredClone(sauves);
    case "sauvegarde_plan":
      for (let n = 4000; n <= 31_200; n += 6800) { emit("copy-progress", { job: args.job, step: "regarde", octets: true, files: n, totalFiles: 0, done: 0, total: 0, name: "" }); await new Promise((r) => setTimeout(r, 120)); }
      // ?plein : le disque d'archive n'a pas assez de place.
      return { first: !sauves.length, files: 31_204, bytes: 1.18e12, todo: sauves.length ? 412 : 31_204, todoBytes: sauves.length ? 12.6e9 : 1.18e12, changed: sauves.length ? 9 : 0, moved: sauves.length ? 2140 : 0, free: location.search.includes("plein") ? 1.05e12 : 2.9e12, missing: location.search.includes("plein") ? 0.13e12 : 0, unread: 0, links: 0, others: location.search.includes("autres") ? ["Monsieur Kobayashi"] : [], speed: null };
    case "sauvegarde_run": {
      const v = volumes.find((x) => x.path === args.source)!, job = String(args.job), first = !sauves.length;
      const s = sauves.find((x) => x.id === v.config!.id) ?? sauvegarde(v.config!.id, v.name, String(args.source), String(args.archive), []);
      if (!sauves.includes(s)) sauves.push(s);
      sauveStop = ""; s.open = s.running = true;
      const files = first ? 31_204 : 412, total = first ? 1.18e12 : 12.6e9; let i = 0;
      for (; i <= 60 && sauveStop !== job; i++) { emit("copy-progress", { job, octets: true, step: i < 8 ? "regarde" : "copie", files: Math.round(i < 8 ? i * 4000 : (files * (i - 8)) / 52), totalFiles: files, done: i < 8 ? 0 : (total * (i - 8)) / 52, total: i < 8 ? 0 : total, name: `CLIENTS/Awa/PHOTOS/Shooting 1/RAW/Awa_${String(i).padStart(4, "0")}.NEF` }); await new Promise((r) => setTimeout(r, 100)); }
      const paused = sauveStop === job; s.running = false; s.open = paused;
      const head = passage(String(args.when), Date.now(), first ? 31_204 : 403, first ? 0 : 9, 0, !paused); s.runs.push(head);
      return { head, paused, failed: location.search.includes("echec") ? [["VIDEOS/Montage.drp", "ouvert dans un autre logiciel"]] : [], links: 0 };
    }
    case "sauvegarde_failed": return [["VIDEOS/Montage.drp", "ouvert dans un autre logiciel"], ["CLIENTS/Koffi", "dossier entier : l'ordinateur refuse de le lire"]];
    case "sauvegarde_stop": sauveStop = String(args.job); return null;
    case "sauvegarde_browse": {
      const path = String(args.path), up = path ? path + "/" : "", depth = up.split("/").length - 1, d = (n: string, files: number, size: number) => ({ name: n, path: up + n, dir: true, files, size, time: now });
      if (!depth) return [d("CLIENTS", 21_040, 7.9e11), d("EVENEMENTS", 1200, 4e10), d("MARIAGES", 7900, 3e11), d("MODELES", 1064, 5e10)];
      if (depth === 1) return ["Awa", "Binta", "Koffi", "Stella"].map((n, i) => d(n, 420 + i * 97, 1.4e10 + i * 2e9));
      if (depth === 2) return [d("PHOTOS", 410, 1.1e10), d("VIDEOS", 10, 3e9)];
      if (depth === 3) return [d("Shooting 1", 410, 1.1e10)];
      return Array.from({ length: 24 }, (_, i) => ({ name: `Awa_${String(i + 1).padStart(4, "0")}.NEF`, path: `${up}Awa_${i}.NEF`, dir: false, files: 1, size: 28e6, time: now - i * 60_000 }));
    }
    case "sauvegarde_restore": await fakeProgress(String(args.job), 24, 1200); return { copied: 22, there: 1, beside: ["Awa_0003 (2).NEF"], failed: [], bytes: 6e8, dest: args.dest ?? "/Volumes/Baladeur 1" };
    case "months_view": return vueMois();
    case "months_photos": return { items: parMois(String(args.month)), off: vueMois().months.find((m) => m.id === args.month)?.off ?? [] };
    case "months_update": return { found: 0, read: 0, gone: 0, stopped: false };
    case "months_owners": return (args.dirs as string[]).map((d) => { const m = /(CLIENTS|MODELES|MARIAGES|EVENEMENTS)\/([^/]+)/.exec(d); return m ? [m[0], m[2]] : [d, ""]; });
    case "months_forget": return;
    case "months_stop": moisStop = true; return;
    case "months_scan": {
      moisStop = false;
      for (let i = 1; i <= 8 && !moisStop; i++) { await new Promise((r) => setTimeout(r, 300)); emit("months-progress", ["Kobayashi", i * 6100, moisVus ? 0 : i * 5900]); }
      if (!moisStop) moisVus = true;
      return { found: 48800, read: 0, gone: 0, stopped: moisStop };
    }
    // Examen rapide au branchement : l'archive « Kobayashi » n'est pas rangée (?rangé : tout est en ordre).
    case "disk_quick_check": return String(args.path).endsWith("Kobayashi") && !location.search.includes("range")
      ? { photos: 15_872, videos: 412, misplacedPhotos: 1240, misplacedVideos: 86, videosInPhotos: 31, photosInVideos: 0, loose: 57, mixedProjects: 12, oldFormat: 9, partial: false, registered: true, role: "archive", name: "Kobayashi" }
      : { photos: 3210, videos: 40, misplacedPhotos: 0, misplacedVideos: 0, videosInPhotos: 0, photosInVideos: 0, loose: 0, mixedProjects: 0, oldFormat: 0, partial: false, registered: true, role: "baladeur", name: "Baladeur 1" };
    // ?clients=vieux : un client livré depuis longtemps, pour « Avez-vous terminé ? ».
    case "list_projects": if (location.search.includes("clients=vieux")) Object.assign(projects.find((p) => p.category !== "perso")!, { status: "livre", deliveredAt: now - 50 * 864e5, created: now - 80 * 864e5, lastActivity: now - 50 * 864e5, lastFileChange: now - 60 * 864e5 }); return projects;
    case "archive_project": await fakeProgress(args.job as string, 120, 800); return { copied: 120, skipped: 0, failed: [], dest: args.archive, bytes: 3e9 };
    case "folder_stamp": return (window as unknown as { __stamp?: string }).__stamp ?? "0";
    case "scan_source": return source();
    case "import_places": {
      const r = args.req as Req & { files: string[]; photoDest?: string; videoDest?: string; studioLayout?: boolean };
      const own = r.drive === "/Volumes/Kobayashi" && !r.studioLayout;
      const hand = (video: boolean) => (video ? r.videoDest : r.photoDest) || "", known = (d: string) => projects.some((x) => x.path === d);
      const one = (video: boolean) => ({ dir: hand(video) ? (known(hand(video)) ? hand(video) : `${hand(video)}/${r.name}`) : own ? `${r.drive}/MR KOBAYASHY 2026/${video ? "VIDEO" : "CLIENT/decembre"}/${r.name}` : clientDir(r, video).toString(), how: hand(video) ? "choisi" : own ? "vu" : "studio" });
      const vid = (f: string) => /\.(mov|mp4)$/i.test(f);
      return { photo: r.files.some((f) => !vid(f)) ? one(false) : null, video: r.files.some(vid) ? one(true) : null, habit: r.drive === "/Volumes/Kobayashi" };
    }
    case "source_doubles": await new Promise((ok) => setTimeout(ok, 700)); return (args.files as [string, number][]).slice(-60).map(([path], i) => ({ path, at: i < 40 ? `/Volumes/Kobayashi/MR KOBAYASHY 2026/CLIENT/decembre/anya/${path.split("/").pop()}` : i < 55 ? "/Volumes/Baladeur 1/Copie Stella/DOT/DSC_1.NEF" : path, onSource: i >= 55 }));
    case "project_of": {
      // Le projet qui contient ce dossier (comme find_root : on remonte les dossiers parents).
      const p = String(args.path);
      const hit = projects.filter((x) => p === x.path || p.startsWith(x.path + "/")).sort((a, b) => b.path.length - a.path.length)[0];
      return hit ? [hit.path, hit] : null;
    }
    case "track_project": {
      const path = String(args.path);
      const have = projects.find((x) => x.path === path);
      if (have) return have;
      // Comme check_trackable côté Rust : pas un disque, un dossier principal ni un dossier au-dessus de projets.
      const name = path.split("/").pop() || "";
      if (/^\/Volumes\/[^/]+$/.test(path) || /^(client|clients|wedding|weddings|mariages?|projet perso|\d{4}|semaine .*|\d{2} - .*|\d{1,2} +(janv|f[ée]v|mars|avr|mai|juin|juil|ao[uû]|sept|oct|nov|d[ée]c)[a-zéû]*|janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre|captureone|s[ée]lections?)$/i.test(name.trim()) || projects.some((x) => x.path.startsWith(path + "/")))
        throw `« ${name} » range plusieurs séances. Ouvrez le dossier de la séance`;
      const p = { ...project(projects.length + 1, path.split("/").pop() || "Projet", String(args.category), 0, null, "tri", false, String(args.media)), path, client: "", deliverCount: null, assignee: "" };
      p.deadlineDays = ({ client: 7, mariage: 30, evenement: 14 } as Record<string, number>)[p.category] ?? null;
      projects.push(p);
      return p;
    }
    case "untrack_project": { const i = projects.findIndex((x) => x.path === args.path); if (i >= 0) projects.splice(i, 1); return null; }
    case "update_project": { const p = projects.find((x) => x.path === args.path); if (p) Object.assign(p, args.patch); return null; }
    case "exif_info": return [["Appareil", "NIKON Z 6_2"], ["Objectif", "NIKKOR Z 50mm f/1.8 S"], ["Prise de vue", "2026-12-20 15:42:10"], ["Vitesse", "1/250 s"], ["Ouverture", "f/2.8"], ["ISO", "400"], ["Focale", "50 mm"]];
    case "shot_infos": return Object.fromEntries((args.paths as string[]).map((p) => [p, shotOf(p)]));
    case "read_iptc": return { title: "Cérémonie à la mairie", description: "Sortie des mariés, lumière de fin d'après-midi.", creator: "Sixtine Studio 8", rights: "© Sixtine Studio 8", city: "Abidjan", country: "Côte d'Ivoire", keywords: ["Mariage", "Détails"] };
    case "write_iptc": return [];
    case "tether_info": return { gphoto: "/opt/homebrew/bin/gphoto2", cameras: location.search.includes("nocam") ? [] : ["Sony ILCE-1M2"], error: null }; // ?nocam : démo « rien de branché »
    case "prepare_project": {
      // Comme drives.rs : PHOTOS/<CATÉGORIE>/2026/Décembre/<nom> - 21 décembre, photos directement dedans.
      const r = args.req as Req;
      const dir = clientDir({ ...r, date: r.date || "2026-12-21", drive: "/Volumes/Baladeur 1" }, false);
      return [dir, dir];
    }
    case "tether_running": return tetherTimer !== null;
    case "tether_stop": stopMockTether(); return null;
    case "tether_start": {
      stopMockTether();
      const req = args.req as { mode: string; dest: string; backup: string | null };
      tetherShot = (n) => {
        const name = `Studio_${String(n).padStart(3, "0")}.${req.mode === "camera" ? "ARW" : "NEF"}`;
        emit("tether-shot", { path: `${req.dest}/${name}`, name, kind: "raw", size: 29e6, mtime: Date.now(), count: n, backup: req.backup ? true : null, error: null });
      };
      // Démo : une photo de temps en temps, comme si l'on déclenchait sur l'appareil.
      tetherTimer = window.setInterval(() => tetherShot?.(++tetherN), req.mode === "camera" ? 6000 : 1800);
      if (req.mode === "camera") setTimeout(() => emit("tether-status", location.search.includes("c1") ? { state: "reconnexion", camera: null, battery: null, message: "Capture One garde l'appareil photo pour lui.", holder: "Capture One" } : { state: "connecte", camera: "Sony ILCE-1M2", battery: "82 %", message: null, holder: null, af: true, mf: true }), 400);
      return null;
    }
    case "tether_trigger":
      if (tetherTimer === null) throw "Aucune séance en cours";
      setTimeout(() => tetherShot?.(++tetherN), 350);
      return null;
    case "tether_live": {
      if (liveTimer !== null) clearInterval(liveTimer);
      liveTimer = null;
      if (args.on) liveTimer = window.setInterval(() => emit("tether-preview", liveFrame()), 1000 / 12);
      return null;
    }
    case "tether_settings": return camSettings.map((c) => ({ ...c, choices: [...c.choices] }));
    case "tether_set": {
      const c = camSettings.find((x) => x.key === args.key);
      if (!c || c.readonly || !c.choices.includes(String(args.value))) throw "Réglage impossible sur cet appareil";
      c.value = String(args.value);
      return null;
    }
    case "tether_focus": case "tether_take": if (cmd === "tether_take") setTimeout(() => emit("tether-status", { state: "connecte", camera: "Canon EOS R5 C", battery: "18 %", message: null, holder: null, af: true, mf: true }), 1200); return null;
    case "disk_room": return 412e9;
    case "face_zones": return [[0.46, 0.2, 0.28, 0.42]];
    case "tether_download": {
      const files = entries(String(args.dest)).slice(0, 24);
      for (let i = 0; i < files.length; i++) {
        await new Promise((r) => setTimeout(r, 70));
        emit("tether-download", { done: i + 1, total: files.length, name: files[i].name });
      }
      return files.length;
    }
    case "warm_cache": return null;
    case "c1_summary": return { total: 341, edited: 120, exported: 80, selected: 8, selEdited: 5, selExported: 2 };
    case "c1_status": return {};
    case "move_paths": case "copy_paths": {
      await fakeProgress(args.job as string, (args.items as string[]).length * 10, 2500);
      const items = args.items as string[]; const dest = String(args.dest);
      return { done: items.length, bytes: items.length * 24e6, moves: cmd === "move_paths" ? items.map((p) => [p, dest + "/" + p.split("/").pop()]) : [], renamed: [], failed: [], dest };
    }
    case "undo_moves": return (args.moves as unknown[]).length;
    case "rename_path": return String(args.path).replace(/[^/]*$/, String(args.name));
    case "new_folder": return `${args.parent}/${args.name || "Nouveau dossier"}`;
    case "dir_stats": return { files: 214, dirs: 4, bytes: 5.2e9, photos: 198, videos: 6 };
    case "delete_dir": return null;
    case "trash_files": return (args.files as string[]).length;
    case "agent_send": {
      const steps: [string, unknown][] = [
        ["agent-event", { kind: "text", text: "Je regarde d'abord ce qu'il y a dans le dossier." }],
        ["agent-event", { kind: "tool", text: "Cherche les fichiers (video) dans 1 dossier(s)" }],
        ["agent-event", { kind: "result", text: "14 fichier(s) trouvé(s), 38,2 Go au total.", ok: true }],
        ["agent-event", { kind: "tool", text: "Crée le dossier « Vidéos regroupées »" }],
        ["agent-event", { kind: "result", text: "Dossier créé : /Volumes/Baladeur 1/Client/Vidéos regroupées", ok: true }],
        ["agent-event", { kind: "tool", text: "Copie 14 élément(s) vers « Vidéos regroupées »" }],
        ["agent-event", { kind: "result", text: "14 élément(s) copié(s) vers /Volumes/Baladeur 1/Client/Vidéos regroupées (38,2 Go).", ok: true }],
        ["agent-event", { kind: "tool", text: "Veut mettre 2 élément(s) à la corbeille" }],
        ["agent-confirm", { id: 1, title: "Mettre 2 élément(s) à la corbeille ?", detail: "Ils resteront récupérables dans la corbeille.", items: ["DSC_1207 (2).MOV", "C0004 copie.MP4"] }],
      ];
      for (const [ev, p] of steps) { await new Promise((r) => setTimeout(r, 350)); emit(ev, p); }
      await new Promise<void>((r) => { mockConfirm = r; });
      emit("agent-event", { kind: "result", text: "Elvis a refusé : la suppression.", ok: false });
      await new Promise((r) => setTimeout(r, 400));
      emit("agent-event", { kind: "text", text: "C'est fait.\n\n• 14 vidéos copiées dans « Vidéos regroupées » (38,2 Go), rien n'a été déplacé ni supprimé.\n• 2 noms existaient déjà : renommés « (2) ».\n• Aucune erreur.\n\nJ'ai aussi repéré 2 doublons ; vous avez préféré les garder." });
      emit("agent-event", { kind: "done", text: "" });
      return null;
    }
    case "agent_confirm": mockConfirm?.(); return null;
    case "agent_stop": case "agent_reset": case "agent_task_status": return null;
    case "agent_memory": return {
      items: [
        { kind: "me", text: "Copie toutes les vidéos du shooting Awa dans « Vidéos regroupées »." },
        { kind: "text", text: "Je cherche les vidéos, puis je les copie." },
        { kind: "tool", text: "Cherche les fichiers (video) dans 1 dossier(s)", ok: true, detail: "14 fichier(s) trouvé(s), 38,2 Go au total." },
        { kind: "tool", text: "Copie 14 élément(s) vers « Vidéos regroupées »", ok: false, detail: "interrompu par la fermeture" },
        { kind: "sep", text: "— Reprise après redémarrage —" },
      ],
      interrupted: [{ id: 1, tool: "copy_files", summary: "Copie 14 élément(s) vers « Vidéos regroupées »", started: Date.now() / 1000 - 3600, status: "interrupted", result: "" }],
    };
    case "start_dictation": return true;
    case "delivered_in": return entries(String(args.dir)).slice(0, 5).map((e) => e.name);
    case "delivery_folder": { const p = projects.find((x) => x.path === args.project); if (p) return exportDir(p);
      // Dossier pas suivi : même règle que le moteur (racine du disque, sinon à côté du dossier).
      const dir = String(args.project), name = dir.split("/").pop()!, v = volumes.find((x) => x.config && dir.startsWith(x.path + "/"));
      return v ? [v.path, ...exportFolderPath("2026-12-12", name, layout)].join("/") : dir.replace(/[^/]*$/, "") + "PHOTOS RETOUCHEES/" + name; }
    case "create_client": {
      const r = args.req as Req;
      return { photoDir: r.photo ? ensureClient(r, false) : null, videoDir: r.video ? ensureClient(r, true) : null };
    }
    case "list_clients": {
      const out = new Map<string, { name: string; category: string; date: string; photoDir: string | null; videoDir: string | null }>();
      for (const p of projects.filter((x) => x.drivePath === args.drive)) {
        const k = `${p.category}|${p.name}|${p.shootDate}`;
        const c = out.get(k) ?? { name: p.name, category: p.category, date: p.shootDate, photoDir: null, videoDir: null };
        if (p.media === "video") c.videoDir = p.path; else c.photoDir = p.path;
        out.set(k, c);
      }
      return [...out.values()].sort((a, b) => b.date.localeCompare(a.date));
    }
    case "assign_preview": return assignReport(args.req as Req);
    case "assign_to_client": {
      const r = args.req as Req, rep = assignReport(r);
      await fakeProgress(args.job as string, rep.photos + rep.videos + rep.retouched, rep.copy ? 3000 : 1200);
      for (const video of [false, true]) if (video ? rep.videoDir : rep.photoDir) { const p = ensureClient(r, video); projects.find((x) => x.path === p)!.fileCount += video ? rep.videos : rep.photos; }
      return rep;
    }
    case "add_to_selection": {
      const files = args.files as string[];
      const p = projects.find((x) => files[0]?.startsWith(x.path + "/"));
      return { copied: files.length, already: 0, dest: (p?.path ?? files[0].replace(/\/[^/]*$/, "")) + "/02_SELECTION", failed: [] };
    }
    case "exports_inside": { const dirs = oldExports(String(args.dir)); return { files: dirs.length * 12, dirs }; }
    case "rescue_exports": {
      const dirs = oldExports(String(args.dir));
      dirs.forEach((x) => rescued.add(x));
      const dest = exportDir(projects[4]);
      return { moved: dirs.length * 12, dest, moves: dirs.map((x) => [x, dest]), failed: [] };
    }
    case "check_delivery": return {
      selection_dir: args.project + "/02_SELECTION", delivery_dir: exportDir(projects.find((x) => x.path === args.project) ?? projects[0]), selected: 40, delivered: 39,
      ok: Array.from({ length: 36 }, (_, i) => `DSC_${String(1000 + i * 3)}`),
      missing: ["DSC_1108", "DSC_1112", "DSC_1140"], extra: ["DSC_1205", "DSC_1206"], duplicates: [["DSC_1031", ["DSC_1031", "DSC_1031-2"]]],
    };
    case "people_known": return who.persons.filter((x) => x.name).map((x) => x.name);
    case "people_all": return { photos: looked ? 354 : 0, persons: who.persons.filter(() => looked).map((c) => ({ id: c.id, name: c.name, hint: hint(c), face: c.face, cover: "", count: whereIs(c.id).photos })).sort((a, b) => +!a.name - +!b.name || b.count - a.count) };
    case "people_where": await new Promise((r) => setTimeout(r, 200)); return whereIs(String(args.id));
    case "people_photos": { const w = whereIs(String(args.id)); return w.folders.filter((f) => f.path).flatMap((f) => entries(f.path).filter((e) => f.names.includes(e.name))); }
    case "people_scan": await fakeProgress(String(args.job), 354, 3000); { const n = looked ? 0 : 354; looked = true; return { photos: 354, new: n, unread: n && 1, stopped: false, error: null }; }
    case "reunir_find": return { persons: together ? [] : apart(), photos: 354, loose: location.search.includes("loose") ? 3 : 0 };
    case "reunir_plan": {
      await new Promise((r) => setTimeout(r, 120));
      const parent = (v: boolean) => `${args.category === "perso" ? "MODELES" : "CLIENTS"}/${args.name}/${v ? "VIDEOS" : "PHOTOS"}`, moves: { from: string; to: string }[] = [], stay: string[] = [];
      let n = args.name === "Awa" && args.category === "client" || args.name === "Fatou" && args.category === "perso" ? 1 : 0;
      for (const d of args.dirs as string[]) {
        if (d.startsWith(parent(false) + "/")) { stay.push(d); continue; }
        moves.push({ from: d, to: `${parent(false)}/Shooting ${++n}` });
        if (d.includes("Awa K")) moves.push({ from: "MODELES/Awa K/VIDEOS/Tournage 1", to: `${parent(true)}/Tournage 1` });
      }
      const films = moves.some((m) => m.from.includes("Awa K")) ? ["MODELES/Awa K/VIDEOS/Tournage 2"] : [];
      for (const f of films) if ((args.films as string[]).includes(f)) moves.push({ from: f, to: `${parent(true)}/Tournage 2` });
      return { folder: parent(false).replace("/PHOTOS", ""), exists: n > moves.length || stay.length > 0, moves, stay, other: args.name === "Koffi" && args.category === "client", unseen: args.name === "Lyne", films };
    }
    case "reunir_apply": {
      const sets = args.sets as { moves: { from: string; to: string }[] }[], l = sets.flatMap((x) => x.moves);
      await fakeProgress(args.job as string, l.length, 600); together = true;
      return { done: l.length, failed: [], moves: l.map((m) => [`${args.root}/${m.from}`, `${args.root}/${m.to}`]), archived: 1 };
    }
    case "reunir_cuts": return location.search.includes("coupure") && !cutTold++ ? [{ root: "/Volumes/Baladeur 1", drive: "Baladeur 1", moves: [["/Volumes/Baladeur 1/CLIENTS/Awa K/PHOTOS/Shooting 1", "/Volumes/Baladeur 1/CLIENTS/Awa/PHOTOS/Shooting 2"]], last: true }] : [];
    case "reunir_homes": return args.id === "n1" ? [{ root: "/Volumes/Baladeur 1", drive: "Baladeur 1", role: "baladeur", category: "client", name: "Awa", folder: "CLIENTS/Awa", shoots: 3 }] : [];
    case "people_scan_stop": case "people_stop": case "find_stop": case "scene_stop": return null;
    case "find_names": {
      const r = args as { job: number; query: string }, p = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      const all = [["Baladeur 1/PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre", 1], ["Kobayashi/PHOTOS/MARIAGES/2025/Mariage Awa & Koffi", 1], ["Kobayashi/PHOTOS/PERSO/2025/Stella", 1], ["Kobayashi/VIDEOS/CLIENTS/2024/Clip Awa", 1],
        ["Baladeur 1/PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/Awa_0001.NEF", 0], ["Baladeur 1/PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/Awa_0002.NEF", 0], ["Baladeur 1/Contrat Awa.pdf", 0]] as const;
      const q = p(r.query).split(/\s+/).filter(Boolean);
      const hits = all.filter(([x]) => q.every((w) => p(x).includes(w)) && q.some((w) => p(x.split("/").pop()!).includes(w))).map(([x, d]) => ({ path: "/Volumes/" + x, name: x.split("/").pop(), isDir: !!d, kind: /NEF$/.test(x) ? "raw" : null, rank: 2 }));
      await new Promise((r) => setTimeout(r, 250)); emit("find-hits", { job: r.job, hits });
      return { stopped: false, more: false };
    }
    case "scene_state": return location.search.includes("scenes") ? [{ name: "Kobayashi", count: 1240 }] : [];
    case "scene_words": return { photos: [], moved: 0 };
    case "scene_estimate": await new Promise((r) => setTimeout(r, 300)); return { photos: 15_872, known: 0, todo: 1_640, usd: 0.18 };
    case "scene_prepare": await fakeProgress(String(args.job), 1640, 3000); return { described: 1632, reused: 0, refused: 8, stopped: false, error: null };
    case "scene_search": {
      await new Promise((r) => setTimeout(r, 700));
      const f = (n: number, date: string, text: string, sure: boolean, off = false) => { const rel = `PHOTOS/PERSO/2025/Stella/Stella_00${n}.NEF`; return { path: off ? "" : `/Volumes/Kobayashi/${rel}`, disk: off ? "Archive 2" : "Kobayashi", rel, date, text, sure }; };
      return { moved: 3, photos: [f(12, "2025-03-14", "Jeune femme en longue robe rouge, debout au bord de l'eau, plage au coucher du soleil.", true), f(31, "2025-03-14", "Femme en robe rouge assise sur le sable, chapeau de paille, plage.", true), f(44, "2025-07-02", "Femme en tailleur rouge devant un mur blanc, en ville.", false, true)] };
    }
    case "people_analyze": {
      const paths = args.paths as string[];
      for (let i = 1; i <= 5; i++) { emit("people-progress", [Math.round((paths.length * i) / 5), paths.length]); await new Promise((r) => setTimeout(r, 120)); }
      return people(paths);
    }
    case "people_meet": await new Promise((r) => setTimeout(r, 400)); return people(args.paths as string[], location.search.includes("inconnu") ? 1 : 0);
    // « ?plusieurs » : la carte contient trois personnes qui se suivent, et quelques photos de dos.
    case "people_split": {
      const files = args.files as [string, number][], many = location.search.includes("plusieurs"), turn = ++splitTurn;
      for (let i = 1; i <= 8; i++) { emit("split-progress", [Math.round((files.length * i) / 8), files.length]); await new Promise((r) => setTimeout(r, 150)); if (turn !== splitTurn) throw "Analyse arrêtée."; }
      const l = [who.persons[0], ...who.persons.slice(1, many ? 3 : 1)], of: Record<string, string> = {};
      files.forEach(([p], i) => { const x = i / files.length, k = !many || x < 0.5 ? 0 : x < 0.55 ? -1 : x < 0.8 ? 1 : 2; if (l[k]) of[p] = l[k].id; });
      return { persons: l.map((c) => ({ id: c.id, name: c.name, face: c.face, count: Object.values(of).filter((x) => x === c.id).length, cover: "" })), of, asks: many ? who.asks : [] };
    }
    case "people_split_stop": splitTurn++; return null;
    case "people_name": {
      const l = args.kind === "p" ? who.persons : who.places, ids = args.ids as string[], first = l.find((x) => x.id === ids[0]);
      const same = args.name ? l.find((x) => x.name?.toLowerCase() === String(args.name).toLowerCase() && !ids.includes(x.id)) : null;
      const keep = same ?? first; if (!keep) return ids[0];
      if (args.name) keep.name = String(args.name);
      for (const x of [...l]) if (x !== keep && ids.concat(first?.id ?? "").includes(x.id)) { keep.also.push(x.n, ...x.also); keep.name ??= x.name; l.splice(l.indexOf(x), 1); }
      if (keep.id.startsWith("c")) keep.id = "n" + keep.id.slice(1);
      who.asks = who.asks.filter((q) => l.some((x) => x.id === q.a) && l.some((x) => x.id === q.b));
      return keep.id;
    }
    case "people_differ": who.asks = []; return null;
    case "people_correct": return args.id || who.persons[0].id;
    case "people_forget": for (const x of [...who.persons, ...who.places]) if (!args.id || x.id === args.id) x.name = null; return null;
    case "ai_places": return { places: (args.covers as string[]).map((_, i) => ({ index: i + 1, name: ["Chambre blanche", "Studio fond gris", "Terrasse"][i] ?? "" })) };
    case "online_ping": return null;
    // Galerie toute neuve de la démo : le client n'a encore rien ouvert.
    case "gallery_selection": if ((projects.find((x) => x.path === args.project) as { gallery?: { id: string } } | undefined)?.gallery?.id === "N3wGa11eryX9pQ2m") return { picked: [], validated: false, updated: now, comment: "", opened: 0, validatedAt: null };
      return { picked: Array.from({ length: 8 }, (_, i) => `DSC_${1201 + i * 3}.jpg`), validated: true, notes: { "DSC_1204.jpg": { love: true, text: "Ma préférée, je la veux en grand format" }, "DSC_1210.jpg": { love: false, text: "Pouvez-vous enlever le bouton sur la joue ?" } }, updated: now - 3600_000, comment: "Merci beaucoup ! Pouvez-vous enlever le bouton sur la photo 12 ?", opened: now - DAY, validatedAt: now - 3600_000 };
    case "gallery_apply": return { copied: 8, already: 0, missing: [], dest: "/Volumes/Baladeur 1/…/02_SELECTION" };
    // Même calcul de place et de taille que le vrai filigrane (export.rs), en plus simple.
    case "fonts": return ["Arial", "Courier New", "Georgia", "Times New Roman"].flatMap((f) => ["", "Bold"].map((s) => ({ id: f.replace(/ /g, "") + (s && "-" + s), family: f, style: s })));
    case "exports_month": { const r = args as { dir: string; year: number; month: number }, v = volumes.find((x) => r.dir.startsWith(x.path)); return [v?.path ?? "/Users/studio/Pictures", ...exportFolderPath(`${r.year}-${r.month}-01`, "x", { tree: "jour" }).slice(0, 3)].join("/"); }
    case "gallery_preview": {
      const r = args as { files: string[]; maxEdge: number; watermark: { text: string; position: string; opacity: number; scale: number } | null };
      const im = new Image(); im.src = fileUrl("preview", r.files[0]); await im.decode();
      const k = r.maxEdge / Math.max(im.width, im.height), c = document.createElement("canvas"), x = c.getContext("2d")!;
      const W = (c.width = Math.round(im.width * k)), H = (c.height = Math.round(im.height * k)), t = r.watermark;
      x.drawImage(im, 0, 0, W, H);
      if (t) {
        x.font = "bold 100px sans-serif"; const size = 100 * W * t.scale / x.measureText(t.text).width, w = W * t.scale;
        x.font = `bold ${size}px sans-serif`; x.globalAlpha = t.opacity; x.fillStyle = "#fff"; x.textBaseline = "middle";
        if (t.position === "tile") for (let y = 0, n = 0; y < H; y += size * 3, n++) for (let q = n % 2 ? -w * 0.75 : 0; q < W; q += w * 1.5) x.fillText(t.text, q, y);
        else x.fillText(t.text, t.position === "bottom-right" ? W - w - H * 0.03 : t.position === "bottom-left" ? H * 0.03 : (W - w) / 2, t.position === "center" ? H / 2 : H - size);
      }
      return new Promise((ok) => c.toBlob(async (b) => ok(await b!.arrayBuffer()), "image/jpeg", 0.8));
    }
    case "gallery_publish": {
      const total = (args.req as { files: string[] }).files.length;
      for (let i = 1; i <= total; i += 7) setTimeout(() => emit("copy-progress", { done: Math.min(i, total), total, name: "DSC_" + (3000 + i) + ".jpg", job: args.job }), i * 8);
      await new Promise((r) => setTimeout(r, total * 8 + 50));
      const gallery = { id: "N3wGa11eryX9pQ2m", url: "https://planche-selection.studio8.workers.dev/g/N3wGa11eryX9pQ2m", published: now, count: total, pin: (args.req as { pin: string }).pin, expires: now + 60 * DAY, files: {}, appliedAt: null, appliedCount: 0 };
      const p = projects.find((x) => x.path === (args.req as { project: string }).project) as Record<string, unknown> | undefined;
      if (p) p.gallery = gallery;
      return { gallery, uploaded: total, failed: [] };
    }
    case "album_publish": {
      const vids = (args.req as { videos: unknown[] }).videos.length, r = args.req as { files: string[]; project: string; pin: string; days: number; locked: boolean }, total = r.files.length;
      for (let i = 1; i <= total; i++) { emit("copy-progress", { done: i, total, name: `Awa_${i}.jpg`, job: args.job }); await new Promise((ok) => setTimeout(ok, 40)); }
      const album = { id: "A1bumDem0Pq7xY" + freeAlbums.size, url: "https://planche-selection.studio8.workers.dev/a/A1bumDem0Pq7xY" + freeAlbums.size, published: now, count: total, videos: vids, pin: r.pin, expires: 0, until: r.days && !r.locked ? now + r.days * DAY : 0, locked: !!r.locked, days: r.days, due: (args.req as { due: number }).due, files: Object.fromEntries(r.files.map((f) => [f.split("/").pop()!, f])), cover: r.files[0]?.split("/").pop() ?? "", appliedAt: null, appliedCount: 0, theme: (args.req as { theme: string }).theme, design: (args.req as { design: Design | null }).design, message: (args.req as { message: string }).message, thanks: (args.req as { thanks: string }).thanks };
      const p = projects.find((x) => x.path === r.project) as Record<string, unknown> | undefined;
      if (p) p.album = album;
      const f = freeAlbums.get(r.project); if (f) { f.album = album; f.client = (args.req as { client: string }).client; }
      return album;
    }
    case "album_design": { // démo : une réponse fixe, dont un choix inconnu et un dessin hors cadre que l'application doit remplacer
      const q = args.ask as { wish: string; previous: Design | null }; await new Promise((ok) => setTimeout(ok, 900));
      return { usd: 0.05, design: { concept: q.wish ? `Comme demandé : ${q.wish}.` : "Une soirée de bijoux et de fleurs, dans la couleur de la robe.", message: "Voici vos photos. Gardez-les près de vous.", thanks: "Merci pour votre confiance.\nÀ très bientôt.", seed: "", motif: [], rows: [], css: "",
        style: { ...q.previous?.style, lettres: "Gloock", fond: /clair/.test(q.wish) ? "clair" : "vif", teinte: "photo", forme: "arche", lever: "", motifs: [["créole", "M12 3a9 9 0 1 0 .1 0M12 7a5 5 0 1 0 .1 0"], ["feuille", "M4 20C3 10 9 4 20 4C20 15 14 21 4 20M4 20L15 9"], ["éventail", "M12 20L3 9Q12 1 21 9L12 20M12 20V5M12 20L7 6M12 20L17 6"], ["perle", "M12 6a6 6 0 1 0 .1 0M9 10q1-2 3-2"], ["hors cadre", "M0 0L90 90"]].map(([nom, d]) => ({ nom, d })) } } };
    }
    case "album_state": return { picked: [], validated: false, updated: now, comment: "", opened: now - 7200_000, validatedAt: null, downloaded: now - 3600_000, keep: now - 1800_000 };
    case "album_unlock": { const a = ((projects.find((x) => x.path === args.project) ?? freeAlbums.get(args.project as string)) as { album: { days: number; until: number; locked: boolean } }).album; return Object.assign(a, { locked: false, until: a.days ? now + a.days * DAY : 0 }); }
    case "album_remove": return null;
    case "finished_place": return /retouch|export|livr/i.test(String(args.dir));
    case "album_keep": { const f = freeAlbums.get(String(args.project)) ?? projects.find((x) => x.path === args.project) as Record<string, unknown>; return (f.album = { ...(f.album as object), [args.until ? "until" : "expires"]: args.date }); }
    case "album_new": { const dir = String(args.dir), at = "/app/albums/" + (freeAlbums.size + 1), f = projects.find((x) => x.path === args.project) as Record<string, unknown> | undefined; freeAlbums.set(at, { id: at, name: f?.name ?? dir.split("/").pop(), client: "", category: f?.category ?? "", media: "album", exports: dir, albumOf: f ? args.project : "", status: "", album: null }); return [at, { ...freeAlbums.get(at) }]; }
    case "albums_free": return [...freeAlbums].filter(([, p]) => p.album).reverse();
    case "online_usage": return { used: 1.3e9, free: 10 * 1024 ** 3, album: 10 };
    case "spaces": if (location.search.includes("vieille-page")) throw "serveur de sélection : erreur 404"; return structuredClone(mockSpaces);
    case "loyalty_save": Object.assign(mockSpaces, args.card); return null;
    case "space_add": {
      const l = args.albums as string[]; let s = mockSpaces.list.find((x) => x.slug === args.slug);
      if (!s) { const slug = String(args.name).toLowerCase().replace(/[^a-z]+/g, "-") + "-d3m" + "abc"; mockSpaces.list.push((s = { slug, url: "https://sixtine-studio-8.studio8.workers.dev/" + slug, name: String(args.name), visits: 0, at: now })); }
      s.visits += l.length;
      for (const a of l) { const f = freeAlbums.get(a) ?? projects.find((x) => x.path === a) as Record<string, unknown>; Object.assign(f.album as object, { space: s.slug, spaceUrl: s.url }); }
      return { ...s };
    }
    case "space_drop": { const f = freeAlbums.get(String(args.project)) ?? projects.find((x) => x.path === args.project) as Record<string, unknown>; return Object.assign(f.album as object, { space: "", spaceUrl: "" }); }
    case "gallery_notes": case "gallery_mark": case "gallery_reopen": case "gallery_remove": return null;
    case "team_publish": return null;
    case "team_read": return [
      { member: "Studio", updated: Date.now() - 120000, rows: projects.filter((p: { media: string }) => p.media !== "video").map((p: Record<string, unknown>, i: number) => ({ ...p, photos: p.fileCount, edited: [120, 0, 380, 50, 0, 10][i % 6], exported: [80, 0, 200, 0, 0, 0][i % 6], member: "Studio", seen: Date.now() })) },
      { member: "Awa (retouche)", updated: Date.now() - 3600000, rows: [{ id: "x1", name: "Mariage Koffi & Aïcha", client: "Koffi", category: "mariage", shootDate: "2026-12-12", created: Date.now() - 8 * 86400000, deadlineDays: 14, status: "retouche", driveName: "Baladeur 2", photos: 812, edited: 430, exported: 0, lastActivity: Date.now(), member: "Awa (retouche)", seen: Date.now() }] },
    ];
    case "rotate_files": return [];
    case "contact_sheet": {
      const n = (args.paths as string[]).length;
      await fakeProgress(args.job as string, n, 1500);
      const o = args.opts as { title: string };
      const d = String(args.dest);
      return d.toLowerCase().endsWith(".pdf") ? d : `${d}/${o.title || "Planche contact"}.pdf`;
    }
    // La démo de « Ranger avec Claude » passe par organizeMockPlan (organize.ts) ; ceci n'est qu'un filet.
    case "organize_propose": return { summary: "Dossier déjà bien rangé (démo).", observations: [], tree: [], legend: [], steps: [] };
    case "organize_apply": return (args.steps as { id: number; to: string | null }[]).map((s) => ({ id: s.id, ok: true, message: "Fait (démo)", newPath: s.to ?? undefined, moves: [] }));
    // Démo : un serveur de sélection en ligne fictif est déjà réglé.
    case "load_settings": return settings ?? { ...(location.search.includes("complet") ? { affichage: "complet" } : {}), online: { url: "https://planche-selection.studio8.workers.dev", token: "demo", studio: "Studio 8", maxEdge: 1600, days: 60, watermark: true } };
    // Rapports d'erreur : gardés en mémoire ; « ?rapports » en montre un. Ici rien n'est nettoyé, c'est le moteur qui le fait.
    case "rapport_ajouter": rapports.unshift({ kind: args.kind, last: Date.now(), n: 1, envoye: false, texte: JSON.stringify(args, null, 2) }); return null;
    case "rapports_lire": return rapports;
    case "rapports_envoyer": rapports.forEach((r) => (r.envoye = true)); return rapports.length;
    case "rapports_effacer": rapports.length = 0; return null;
    case "save_settings": settings = args.value; return null;
    case "cache_info": return 412e6;
    case "ensure_tree": return 0;
    // Jamais 02_SELECTION, 02_MONTAGE, 03_ASSETS ni un dossier de client récent : seulement ce que l'ancienne version préparait.
    case "unused_dirs": return [(args.path as string) + "/PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 4 - 22 au 28 déc", (args.path as string) + "/PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/Client 1/01_RAW", (args.path as string) + "/PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/03_A_RETOUCHER", (args.path as string) + "/PHOTOS/MARIAGES/2027"];
    case "remove_unused_dirs": return (args.dirs as string[]).length;
    case "import_shoot": if (location.search.includes("plusieurs")) {
      const r = args.req as Req & { files: string[] };
      ((window as unknown as { __imports?: unknown[] }).__imports ??= []).push(r);
      await fakeProgress(args.job as string, r.files.length, 300);
      const gs = (args.req as { groups?: { folder: string }[] }).groups ?? [];
      const dirs = gs.length ? gs.map((g) => clientDir({ ...r, name: g.folder }, false).toString()) : [clientDir(r, false).toString()];
      return { dirs, rawDirs: dirs.map((d) => d + "/RAW"), rawDir: dirs[0] + "/RAW", photoDir: dirs[0], videoDir: null, report: { copied: r.files.length, skipped: 0, failed: [], dest: "", bytes: r.files.length * 3e7 } };
    }
      await fakeProgress(args.job as string, 180, 4000); return { photoDir: "/Volumes/Baladeur 1/CLIENTS/Awa/PHOTOS/Shooting 2", videoDir: null, report: { copied: 180, skipped: 0, failed: [], dest: "", bytes: 5.4e9 } };
    case "ai_suggest_import": return { category: "client", projectName: "Shooting studio Awa", reason: "Fond uni et éclairage de studio, une seule personne : séance client en studio." };
    // Tri avec l'IA : review.ts a sa propre démo ; ces réponses servent seulement si on appelle les commandes directement.
    case "quality_analyze": return (args.paths as string[]).map((path, i) => ({ path, sharpness: (i * 37) % 100, brightness: 128, highlights: 0, shadows: 0, flags: (i * 37) % 100 < 15 ? ["flou"] : [], groupId: null, groupSize: 0, duplicateOf: null, error: null }));
    case "quality_cancel": return null;
    case "ai_review_batch": return { refused: false, message: "", photos: (args.paths as string[]).map((_, i) => ({ index: i + 1, rating: i % 5 === 0 ? -1 : (i % 4) + 2, issues: i % 5 === 0 ? ["flou"] : [], note: "" })) };
    case "ai_review": return { summary: "Série homogène. 4 photos floues, 2 avec les yeux fermés.", photos: (args.paths as string[]).map((_, i) => ({ index: i + 1, rating: i % 5 === 0 ? -1 : (i % 4) + 2, issues: i % 5 === 0 ? ["flou"] : [], note: "" })) };
    default: return null;
  }
}

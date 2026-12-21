// Données fictives pour travailler sur l'interface dans un navigateur, hors application.
const DAY = 86_400_000;
const now = Date.now();
const layout = {
  photos: "PHOTOS", videos: "VIDEOS",
  categories: [
    { key: "perso", folder: "PERSO", prefix: "Projet" },
    { key: "client", folder: "CLIENTS", prefix: "Client" },
    { key: "mariage", folder: "MARIAGES", prefix: "Mariage" },
  ],
  // Rangement par client et date : PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre, photos directement
  // dedans, plus 02_SELECTION et 04_LIVRAISON créés vides.
  tree: "jour", version: 3, weekly: false, placeholders: 0, rawInRoot: true,
  photoSubdirs: ["02_SELECTION", "04_LIVRAISON"],
  videoSubdirs: ["02_MONTAGE", "03_EXPORT"],
};
const volumes = [
  { name: "Baladeur 1", path: "/Volumes/Baladeur 1", isCard: false, config: { id: "b1", name: "Baladeur 1", role: "baladeur", layout, created: now } },
  { name: "Kobayashi", path: "/Volumes/Kobayashi", isCard: false, config: { id: "k", name: "Kobayashi", role: "archive", layout, created: now } },
  { name: "NIKON Z 6_2", path: "/Volumes/NIKON Z 6_2", isCard: true, config: null },
];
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
    taken: `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`,
  };
}
const CAT_DIR: Record<string, string> = { perso: "PERSO", client: "CLIENTS", mariage: "MARIAGES", evenement: "EVENEMENTS" };
function project(i: number, name: string, category: string, ageDays: number, deadline: number | null, status: string, touched: boolean, media = "photo") {
  const created = now - ageDays * DAY;
  return {
    id: "p" + i, name, client: name.split(" ").pop(), category, media, created, shootDate: new Date(created).toISOString().slice(0, 10),
    deadlineDays: deadline, status, deliveredAt: status === "livre" ? now - DAY : null, lastActivity: touched ? now - DAY / 3 : created,
    archivedAt: null, archivePath: "", notes: "", deliverCount: category === "perso" ? null : [8, 60, 10, 60, 15, null][i - 1] ?? null, assignee: ["Awa", "Kader", "", "Kader", "Awa", ""][i - 1] ?? "", path: `/Volumes/Baladeur 1/${media === "video" ? "VIDEOS" : "PHOTOS"}/${CAT_DIR[category] ?? "CLIENTS"}/2026/Décembre/${name} - ${String(Math.min(21, 10 + i)).padStart(2, "0")} décembre`,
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
(projects[0] as Record<string, unknown>).gallery = { id: "k7Qm2xPa9TzR4wHn", url: "https://planche-selection.studio8.workers.dev/g/k7Qm2xPa9TzR4wHn", published: now - 2 * DAY, count: 86, pin: "4821", expires: now + 58 * DAY, files: {}, appliedAt: null, appliedCount: 0 };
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
  return { data: c.toDataURL("image/jpeg", 0.7), w: 960, h: 640 };
}
let mockConfirm: (() => void) | null = null;
async function fakeProgress(job: string, total: number, ms: number) {
  for (let i = 1; i <= total; i += Math.max(1, Math.round(total / 20))) {
    await new Promise((r) => setTimeout(r, ms / 20));
    emit("copy-progress", { done: i, total, name: `DSC_${3000 + i}.NEF`, job });
  }
}

export async function mock(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 60));
  switch (cmd) {
    case "list_folder": return entries(String(args.path));
    case "list_all": {
      const p = String(args.path);
      // Dossier d'une séance (« Awa - 12 décembre ») : photos directement dedans + dossiers de travail.
      const shoot = / - \d{2} [a-zéû]+$/.test(p) ? (p.includes("/VIDEOS/") ? ["02_MONTAGE", "03_EXPORT"] : ["02_SELECTION", "04_LIVRAISON"]) : null;
      const dirs = (/^\/Volumes\/[^/]+$/.test(p) ? ["CLIENT", "MARIAGES", "PERSO", "EVENEMENTS"] : shoot ?? ["Capture", "Selects", "Output"]).map((n) => ({ name: n, path: `${p}/${n}`, isDir: true, ext: "", kind: null, size: 0, mtime: Date.now() - 864e5, rating: 0, label: null, keywords: [] }));
      const files = (entries(p) as Array<Record<string, unknown>>).map((e) => ({ ...e, isDir: false }));
      const other = [["Contrat client.pdf", "pdf", 240e3], ["Musique intro.mp3", "mp3", 6e6], ["Notes tournage.txt", "txt", 2e3]].map(([n, x, s]) => ({ name: n, path: `${p}/${n}`, isDir: false, ext: x, kind: null, size: s, mtime: Date.now() - 3600e3, rating: 0, label: null, keywords: [] }));
      return [...dirs, ...files, ...other];
    }
    case "open_default": return null;
    case "list_dirs": if (/^\/Volumes\/[^/]+$/.test(String(args.path))) return ["CLIENT", "LIVRAISON CLIENTS", "PHOTO RETOUCHE", "PROJÀET PERSO", "SEDJRAU", "VIDEO", "WEDDING", "7 jours"].map((n) => ({ name: n, path: `${args.path}/${n}` }));
      if (/ - \d{2} [a-zéû]+$/.test(String(args.path))) return ["02_SELECTION", "04_LIVRAISON"].map((n) => ({ name: n, path: `${args.path}/${n}` }));
      return ["Capture", "Selects", "Output"].map((n) => ({ name: n, path: `${args.path}/${n}` }));
    case "home_dirs": return [{ name: "Accueil", path: "/Users/moi" }, { name: "Images", path: "/Users/moi/Pictures" }];
    case "volumes": return volumes;
    // Examen rapide au branchement : l'archive « Kobayashi » n'est pas rangée (?rangé : tout est en ordre).
    case "disk_quick_check": return String(args.path).endsWith("Kobayashi") && !location.search.includes("range")
      ? { photos: 15_872, videos: 412, misplacedPhotos: 1240, misplacedVideos: 86, videosInPhotos: 31, photosInVideos: 0, loose: 57, mixedProjects: 12, oldFormat: 9, partial: false, registered: true, role: "archive", name: "Kobayashi" }
      : { photos: 3210, videos: 40, misplacedPhotos: 0, misplacedVideos: 0, videosInPhotos: 0, photosInVideos: 0, loose: 0, mixedProjects: 0, oldFormat: 0, partial: false, registered: true, role: "baladeur", name: "Baladeur 1" };
    case "list_projects": return projects;
    case "scan_source": return source();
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
      const r = args.req as { name: string; category: string; date: string };
      const [, m, d] = (r.date || "2026-12-21").split("-").map(Number);
      const month = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"][m - 1];
      const tail = `${String(d).padStart(2, "0")} ${month.toLowerCase()}`;
      const name = r.name.trim().endsWith(tail) ? r.name.trim() : `${r.name.trim()} - ${tail}`;
      const dir = `/Volumes/Baladeur 1/PHOTOS/${CAT_DIR[r.category] ?? "CLIENTS"}/2026/${month}/${name}`;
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
      if (req.mode === "camera") setTimeout(() => emit("tether-status", { state: "connecte", camera: "Sony ILCE-1M2", battery: "82 %", message: null }), 400);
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
    case "tether_download": {
      const files = entries(String(args.dest)).slice(0, 24);
      for (let i = 0; i < files.length; i++) {
        await new Promise((r) => setTimeout(r, 70));
        emit("tether-download", { done: i + 1, total: files.length, name: files[i].name });
      }
      return files.length;
    }
    case "warm_cache": return null;
    case "delete_files": return [];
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
    case "delivery_folder": return args.project + "/04_LIVRAISON";
    case "check_delivery": return {
      selection_dir: args.project + "/02_SELECTION", delivery_dir: args.project + "/04_LIVRAISON", selected: 40, delivered: 39,
      ok: Array.from({ length: 36 }, (_, i) => `DSC_${String(1000 + i * 3)}`),
      missing: ["DSC_1108", "DSC_1112", "DSC_1140"], extra: ["DSC_1205", "DSC_1206"], duplicates: [["DSC_1031", ["DSC_1031", "DSC_1031-2"]]],
    };
    case "online_ping": return null;
    // Galerie toute neuve de la démo : le client n'a encore rien ouvert.
    case "gallery_selection": if ((projects.find((x) => x.path === args.project) as { gallery?: { id: string } } | undefined)?.gallery?.id === "N3wGa11eryX9pQ2m") return { picked: [], validated: false, updated: now, comment: "", opened: 0, validatedAt: null };
      return { picked: Array.from({ length: 8 }, (_, i) => `DSC_${3010 + i * 3}.jpg`), validated: true, updated: now - 3600_000, comment: "Merci beaucoup ! Pouvez-vous enlever le bouton sur la photo 12 ?", opened: now - DAY, validatedAt: now - 3600_000 };
    case "gallery_apply": return { copied: 8, already: 0, missing: [], dest: "/Volumes/Baladeur 1/…/02_SELECTION" };
    case "gallery_publish": {
      const total = (args.req as { files: string[] }).files.length;
      for (let i = 1; i <= total; i += 7) setTimeout(() => emit("copy-progress", { done: Math.min(i, total), total, name: "DSC_" + (3000 + i) + ".jpg", job: args.job }), i * 8);
      await new Promise((r) => setTimeout(r, total * 8 + 50));
      const gallery = { id: "N3wGa11eryX9pQ2m", url: "https://planche-selection.studio8.workers.dev/g/N3wGa11eryX9pQ2m", published: now, count: total, pin: (args.req as { pin: string }).pin, expires: now + 60 * DAY, files: {}, appliedAt: null, appliedCount: 0 };
      const p = projects.find((x) => x.path === (args.req as { project: string }).project) as Record<string, unknown> | undefined;
      if (p) p.gallery = gallery;
      return { gallery, uploaded: total, failed: [] };
    }
    case "gallery_reopen": case "gallery_remove": return null;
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
    case "load_settings": return settings ?? { online: { url: "https://planche-selection.studio8.workers.dev", token: "demo", studio: "Studio 8", maxEdge: 1600, days: 60, watermark: true } };
    case "save_settings": settings = args.value; return null;
    case "cache_info": return 412e6;
    case "ensure_tree": return 0;
    // Jamais 02_SELECTION / 04_LIVRAISON ni un dossier de client récent : seulement ce que l'ancienne version préparait.
    case "unused_dirs": return [(args.path as string) + "/PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 4 - 22 au 28 déc", (args.path as string) + "/PHOTOS/CLIENTS/2026/12 - Décembre/Semaine 3 - 15 au 21 déc/Client 1/01_RAW", (args.path as string) + "/PHOTOS/CLIENTS/2026/Décembre/Awa - 12 décembre/03_A_RETOUCHER", (args.path as string) + "/PHOTOS/MARIAGES/2027"];
    case "remove_unused_dirs": return (args.dirs as string[]).length;
    case "import_shoot": await fakeProgress(args.job as string, 180, 4000); return { photoDir: "/Volumes/Baladeur 1/PHOTOS/CLIENTS/2026/Décembre/Shooting studio Awa - 21 décembre", videoDir: null, report: { copied: 180, skipped: 0, failed: [], dest: "", bytes: 5.4e9 } };
    case "ai_suggest_import": return { category: "client", projectName: "Shooting studio Awa", reason: "Fond uni et éclairage de studio, une seule personne : séance client en studio." };
    // Tri avec l'IA : review.ts a sa propre démo ; ces réponses servent seulement si on appelle les commandes directement.
    case "quality_analyze": return (args.paths as string[]).map((path, i) => ({ path, sharpness: (i * 37) % 100, brightness: 128, highlights: 0, shadows: 0, flags: (i * 37) % 100 < 15 ? ["flou"] : [], groupId: null, groupSize: 0, duplicateOf: null, error: null }));
    case "quality_cancel": return null;
    case "ai_review_batch": return { refused: false, message: "", photos: (args.paths as string[]).map((_, i) => ({ index: i + 1, rating: i % 5 === 0 ? -1 : (i % 4) + 2, issues: i % 5 === 0 ? ["flou"] : [], note: "" })) };
    case "ai_review": return { summary: "Série homogène. 4 photos floues, 2 avec les yeux fermés.", photos: (args.paths as string[]).map((_, i) => ({ index: i + 1, rating: i % 5 === 0 ? -1 : (i % 4) + 2, issues: i % 5 === 0 ? ["flou"] : [], note: "" })) };
    default: return null;
  }
}

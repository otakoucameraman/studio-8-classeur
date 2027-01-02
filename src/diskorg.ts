// « Ranger tout le disque avec Claude » : on lit tout un disque (baladeur ou archive), on
// regroupe les fichiers par séance, Claude donne un type et un nom à chaque groupe, puis on
// range le tout selon la même arborescence que l'importateur :
//   PHOTOS | VIDEOS › CLIENTS › année › mois › projet ; PERSO › nom › année › projet (photos directement dedans)
//   PHOTOS | VIDEOS › MARIAGES | EVENEMENTS › année › client (« Stella »)
//   PHOTOS RETOUCHEES | VIDEOS EXPORTEES › année › mois › projet (à part, jamais avec les photos brutes)
// Mariages et événements : l'appli ne devine pas, ils restent en place tant qu'on n'a pas dit quel client c'est.
// Rien ne bouge avant le clic sur « Ranger » : on relit, on corrige, on décoche, puis on range.
// Aucun fichier n'est supprimé ni écrasé ; tout reste sur le même disque (pas de copie) ;
// le rangement peut être annulé, mis en pause et repris, même après avoir quitté l'application.
import { api, isTauri, listen, Volume } from "./api";
import { folderIcon } from "./icons";
import { background } from "./background";
import { binFiles, runJob, runningJobs } from "./jobs";
import type { MenuItem } from "./menu";
import { app, confirmBox, fmtSize, h, modal, plural, progressBar, saveSettings, settings, toast, exportFolderPath, shootFolderPath } from "./ui";
import { rekeyFolders as followMoves } from "./retouches";
import { rolePicker } from "./settings-view";
import { openDedupe } from "./dedupe";
import { openMenage } from "./menage";

// ---------- types (mêmes noms que le moteur, en camelCase) ----------

/** Type de rangement. « retouche » = photos retouchées ou vidéos finales : dossier à part.
 *  « divers » = Claude ne sait pas : va dans « À TRIER » ou reste en place. */
export type DkCategory = "client" | "mariage" | "evenement" | "perso" | "retouche" | "divers";
/** Contenu du groupe. « mixte » : les photos vont dans PHOTOS, les vidéos dans VIDEOS, même nom de projet. */
export type DkMedia = "photo" | "video" | "mixte";
/** Ce qu'est le groupe : il bouge toujours d'un bloc. */
export type DkKind = "captureone" | "lightroom" | "projet" | "seance" | "vrac" | "logiciel" | "divers";
export type DkStatus = "todo" | "done" | "failed" | "skipped";
export type DkPhase = "scan" | "classify" | "apply" | "undo";

export interface DkCounts { raw: number; image: number; video: number; other: number }

/** Un « groupe » : le plus petit ensemble qui doit bouger d'un bloc (session Capture One, projet, séance, fichiers en vrac d'un même jour…). */
export interface DkUnit {
  id: string;
  /** Dossier du groupe (ou dossier commun des fichiers en vrac). */
  path: string;
  kind: DkKind;
  counts: DkCounts;
  size: number;
  /** Dates de prise de vue (AAAA-MM-JJ), sinon date de modification. */
  dateFrom: string | null; dateTo: string | null;
  cameras: string[];
  /** Quelques noms de fichiers, pour Claude et pour vous. */
  samples: string[];
  /** Fichiers déjà notés ou en couleur (XMP). */
  rated: number;
  /** Noms des dossiers parents (indices : « mariage », un prénom…). */
  clues: string[];
  /** Fichiers du groupe qui existent aussi ailleurs (même nom, même taille). */
  dupes: number;
  /** Déjà à la bonne place selon la convention. */
  placed: boolean;
}

export interface DkInventory {
  root: string; drive: string; scannedAt: number;
  units: DkUnit[];
  files: number; size: number; dirs: number;
  /** Dossiers système ou illisibles laissés de côté. */
  skipped: number;
  /** true : seulement les nouveautés depuis le dernier rangement. */
  incremental: boolean;
}

export interface DkEstimate {
  units: number;
  /** Reconnus sans Claude (déjà rangés, noms clairs, Capture One…). */
  byRules: number;
  /** À demander à Claude. */
  forClaude: number;
  calls: number;
  thumbs: number;
  inputTokens: number; outputTokens: number;
  /** Optionnel : si absent, calculé ici avec les prix du modèle choisi (réglage « Claude »). */
  usd?: number;
  /** Modèle compté (« Fable 5.2 » ou « Opus 5.5 ») ; absent : celui des réglages. */
  model?: string;
}

export interface DkClassifyReport { byRules: number; byClaude: number; failed: number; usd: number }

/** Une ligne du plan : un groupe, sa place actuelle et sa place future. */
export interface DkItem {
  id: string;
  from: string;
  kind: DkKind;
  counts: DkCounts;
  size: number;
  dateFrom: string | null; dateTo: string | null;
  cameras: string[];
  dupes: number;
  placed: boolean;
  category: DkCategory;
  media: DkMedia;
  /** Date de la séance (AAAA-MM-JJ) qui donne année / mois / jour. */
  date: string | null;
  name: string;
  /** 0 à 1. */
  confidence: number;
  reason: string;
  /** Qui a décidé : une règle simple, Claude ou vous. */
  by: "regle" | "claude" | "vous";
  /** Destination (côté PHOTOS, ou VIDEOS pour un groupe vidéo). null = reste en place. */
  to: string | null;
  /** Groupe mixte : destination des vidéos. */
  toVideo: string | null;
  selected: boolean;
  status: DkStatus;
  message: string;
}

export interface DkDup { name: string; size: number; paths: string[] }

export interface DkPlan {
  root: string; drive: string;
  created: number; updated: number;
  items: DkItem[];
  dups: DkDup[];
  incremental: boolean;
  /** Le disque suit la convention (au moins un rangement terminé). */
  harmonized: boolean;
  /** Préparé avec d'anciennes règles : à réanalyser. */
  outdated?: boolean;
}

/** Modification d'une ligne (seuls les champs donnés changent ; le moteur recalcule la destination). */
export interface DkEdit { id: string; name?: string; category?: DkCategory; date?: string | null; selected?: boolean }

export interface DkApplyItem { id: string; status: DkStatus; message: string; to: string | null; toVideo: string | null }
export interface DkApplyReport {
  items: DkApplyItem[];
  /** Déplacements faits [avant, après] (pour les couleurs de dossiers et l'annulation). */
  moves: [string, string][];
  /** Projets ajoutés au suivi (.planche.json). */
  projects: number;
  /** Dossiers devenus vides (proposés à la corbeille à la fin). */
  unused: string[];
  done: number; failed: number;
  /** Mis en pause avant la fin. */
  cancelled: boolean;
}
export interface DkUndoReport {
  restored: number; failed: [string, string][]; moves: [string, string][];
  /** Fiches projet gardées : elles ont servi depuis le rangement (galerie, notes…). */
  kept?: string[];
  /** Fichiers supprimés ou emportés depuis : place d'origine, relative au disque. */
  missing?: string[];
}
/** Une réponse du photographe (dossier relatif au disque, vide = question générale). */
export interface DkAnswer { folder: string; question: string; answer: string }
export interface DkQuestion { folder: string; question: string; options: string[] }
export interface DkInterview { about: string; questions: DkQuestion[] }

export interface DkProgress { root: string; phase: DkPhase; done: number; total: number; name?: string }

/** Rangement pas terminé sur un disque branché. */
export interface DkPending { root: string; drive: string; todo: number; done: number; failed: number; updated: number }

/** Nouveautés hors convention sur un disque déjà rangé. */
export interface DkNews { harmonized: boolean; lastRun: number | null; count: number; canUndo?: boolean; runs?: number; hasPlan?: boolean; phase?: string }

// ---------- accès au moteur ----------
// Le moteur Rust (src-tauri/src/diskorg.rs) a ses propres formes de réponse : on les traduit
// ici dans les formes ci-dessus, pour que l'interface reste simple.

async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

// Formes renvoyées par le moteur.
interface RsUnit {
  id: number; kind: string; rel: string; files: string[];
  raw: number; image: number; video: number; other: number; xmp: number; bytes: number;
  first: string; last: string; day: string; cameras: string[]; dups: number; hasC1: boolean;
  category: string; name: string; date: string; media: string; confidence: number; reason: string;
  source: string; fixed: boolean; checked: boolean; held?: boolean; note: string; status: string; error: string;
  path: string; destPath: string; destVideoPath: string;
}
interface RsPage { total: number; items: RsUnit[] }
interface RsScan { key: string; units: number; files: number; bytes: number; toClassify: number; duplicates: number; leftFiles: number; warnings: string[] }
interface RsEstimate { units: number; byRules: number; toClassify: number; calls: number; inputTokens: number; outputTokens: number; approxUsd: number; model?: string }
interface RsApply { run: number; done: number; failed: number; skipped: number; files: number; projects: number; cancelled: boolean; moves: [string, string][]; errors: [string, string][] }
interface RsInfo { key: string; phase: string; scannedAt: number; convention: boolean; lastRun: number; canUndo: boolean; runs: number; outdated: boolean }
interface RsPending { root: string; name: string; key: string; phase: string; todo: number; done: number; failed: number }
interface RsProgress { job: string; phase: string; done: number; total: number; current: string }

const KIND_OF: Record<string, DkKind> = { session: "captureone", projet: "projet", range: "seance", dossier: "seance", vrac: "vrac", logiciel: "logiciel" };
function kindOf(u: RsUnit): DkKind {
  if (u.kind === "catalogue") return /\.lrcat|lightroom/i.test(u.rel + " " + u.files.join(" ")) ? "lightroom" : "captureone";
  return KIND_OF[u.kind] ?? "divers";
}
const isCat = (c: string): c is DkCategory => (CATS as string[]).includes(c);
function itemOf(u: RsUnit): DkItem {
  return {
    id: String(u.id), from: u.path, kind: kindOf(u),
    counts: { raw: u.raw, image: u.image, video: u.video, other: u.other }, size: u.bytes,
    dateFrom: u.first || null, dateTo: u.last || null, cameras: u.cameras, dupes: u.dups,
    // « Déjà rangé » : à sa place selon la convention, ou projet déjà suivi qui ne bouge pas.
    placed: u.fixed && u.kind !== "logiciel",
    category: isCat(u.category) ? u.category : "divers",
    media: u.media === "video" || u.media === "mixte" ? u.media : "photo",
    date: u.date || null, name: u.name, confidence: Math.max(0, Math.min(1, u.confidence / 100)),
    reason: [u.reason, u.note].filter(Boolean).join(" "),
    by: u.source === "manuel" ? "vous" : u.source === "claude" ? "claude" : "regle",
    // Mariage ou événement laissé en place (`held`) : sa place prévue ne se montre pas encore.
    to: (!u.held && u.destPath) || null, toVideo: (!u.held && u.destVideoPath) || null,
    selected: u.checked, status: (["todo", "done", "failed", "skipped"].includes(u.status) ? u.status : "todo") as DkStatus,
    message: u.error,
  };
}
function unitOf(u: RsUnit): DkUnit {
  const i = itemOf(u);
  return { id: i.id, path: u.path, kind: i.kind, counts: i.counts, size: i.size, dateFrom: i.dateFrom, dateTo: i.dateTo, cameras: u.cameras, samples: u.files, rated: u.xmp, clues: u.rel.split("/").slice(0, -1), dupes: u.dups, placed: i.placed };
}
/** Toutes les lignes du plan (par pages : le moteur en donne 2000 au plus à la fois). */
async function allUnits(root: string, filter: Record<string, unknown> = {}): Promise<RsUnit[]> {
  const out: RsUnit[] = [];
  for (let offset = 0; ; offset += 2000) {
    const p = await invoke<RsPage>("diskorg_plan", { root, offset, limit: 2000, filter });
    out.push(...p.items);
    if (!p.items.length || out.length >= p.total) return out;
  }
}

/** Tâche en cours par disque (pour « Arrêter » et « Mettre en pause »). */
const jobs = new Map<string, string>();
const newJob = (root: string) => { const j = "dk-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); jobs.set(root, j); return j; };
const PHASE: Record<string, DkPhase> = { parcours: "scan", dates: "scan", classement: "classify", rangement: "apply", annulation: "undo" };

/** Suit les évènements « diskorg-progress » de la tâche `job` pendant `run`. */
async function follow<T>(root: string, job: string, onProg: ((p: DkProgress) => void) | undefined, run: () => Promise<T>): Promise<T> {
  const un = onProg ? await listen<RsProgress>("diskorg-progress", (p) => {
    if (p.job !== job || !PHASE[p.phase]) return;
    onProg({ root, phase: PHASE[p.phase], done: p.done, total: p.total, name: p.current || undefined });
  }) : null;
  try { return await run(); } finally { un?.(); if (jobs.get(root) === job) jobs.delete(root); }
}

export async function diskScan(root: string, incremental: boolean, onProg?: (p: DkProgress) => void): Promise<DkInventory> {
  if (!isTauri) return mockScan(root, incremental, onProg);
  const job = newJob(root);
  const s = await follow(root, job, onProg, () => invoke<RsScan>("diskorg_scan", { root, job, incremental }));
  const units = (await allUnits(root)).map(unitOf);
  const info = await invoke<RsInfo>("diskorg_info", { root }).catch(() => null);
  return { root, drive: base(root), scannedAt: info?.scannedAt || Date.now(), units, files: s.files, size: s.bytes, dirs: 0, skipped: 0, incremental };
}
export function diskCancel(root: string): Promise<void> {
  if (!isTauri) { mock.cancel = true; return Promise.resolve(); }
  const job = jobs.get(root);
  return job ? invoke<void>("diskorg_cancel", { job }) : Promise.resolve();
}
export async function diskEstimate(root: string): Promise<DkEstimate> {
  if (!isTauri) return later(() => mockEstimate(root), 300);
  const e = await invoke<RsEstimate>("diskorg_estimate", { root });
  return { units: e.units, byRules: e.byRules, forClaude: e.toClassify, calls: e.calls, thumbs: 0, inputTokens: e.inputTokens, outputTokens: e.outputTokens, usd: e.approxUsd, model: e.model };
}
export async function diskClassify(key: string, root: string, onProg?: (p: DkProgress) => void): Promise<DkClassifyReport> {
  if (!isTauri) return mockClassify(root, onProg);
  const job = newJob(root);
  await follow(root, job, onProg, () => invoke<unknown>("diskorg_classify", { key, root, job }));
  return { byRules: 0, byClaude: 0, failed: 0, usd: 0 };
}
/** Plan enregistré du disque (null s'il n'y en a pas encore). */
export async function diskPlan(root: string): Promise<DkPlan | null> {
  if (!isTauri) return later(() => mock.plans.get(root) ?? null, 200);
  let units: RsUnit[];
  try { units = await allUnits(root); } catch { return null; }
  const [info, dups] = await Promise.all([
    invoke<RsInfo>("diskorg_info", { root }).catch(() => null),
    invoke<DkDup[]>("diskorg_duplicates", { root }).catch(() => [] as DkDup[]),
  ]);
  if (!units.length || info?.phase === "scanned" || !info?.phase) return null;
  const at = info?.scannedAt || Date.now();
  return { root, drive: base(root), created: at, updated: at, items: units.map(itemOf), dups, incremental: false, harmonized: !!info?.convention, outdated: !!info?.outdated };
}
/** Enregistre les corrections et renvoie les lignes à jour (le moteur recalcule les destinations).
 *  Une ligne déjà rangée peut être corrigée : elle redevient « à ranger », depuis sa place actuelle. */
export async function diskUpdate(root: string, edits: DkEdit[]): Promise<DkItem[]> {
  if (!isTauri) return later(() => mockUpdate(root, edits), 80);
  const rs = edits.map((e) => ({ id: Number(e.id), checked: e.selected, name: e.name, category: e.category, date: e.date || undefined }));
  const s = await invoke<{ notFound?: string[] }>("diskorg_update", { root, edits: rs });
  if (s.notFound?.length) toast(missingText(s.notFound), "err", 10000);
  const ids = rs.map((e) => e.id);
  return (await allUnits(root, { ids })).map(itemOf);
}
const missingText = (l: string[]) => `Pas corrigé, dossier introuvable à sa place (déplacé ou renommé depuis ?) : ${l.slice(0, 4).join(", ")}${l.length > 4 ? ` et ${l.length - 4} autres` : ""}.`;
/** Ce que Claude a changé d'après une phrase du photographe. */
export interface DkInstructReport { reply: string; items: DkItem[]; missing: string[] }
/** « Ça, c'est plutôt perso » : Claude traduit la phrase en corrections du plan (rien ne bouge).
 *  `ids` : seulement ces lignes (celles affichées). */
export async function diskInstruct(key: string, root: string, text: string, ids?: string[]): Promise<DkInstructReport> {
  if (!isTauri) return later(() => mockInstruct(root, text, ids), 900);
  const job = newJob(root);
  const r = await follow(root, job, undefined, () => invoke<{ reply: string; changed: number[]; notFound: string[] }>("diskorg_instruct", { key, root, job, text, ids: ids?.map(Number) }));
  return { reply: r.reply, missing: r.notFound, items: r.changed.length ? (await allUnits(root, { ids: r.changed })).map(itemOf) : [] };
}
/** Range tous les groupes cochés (reprend un rangement interrompu). `job` sert à le mettre en pause. */
export async function diskApply(root: string, job: string, onProg?: (p: DkProgress) => void): Promise<DkApplyReport> {
  if (!isTauri) return mockApply(root, job, onProg);
  jobs.set(root, job);
  const r = await follow(root, job, onProg, () => invoke<RsApply>("diskorg_apply", { root, job }));
  const items = (await allUnits(root)).map(itemOf);
  const unused = await invoke<string[]>("diskorg_empty_dirs", { root }).catch(() => [] as string[]);
  return { items: items.map((i) => ({ id: i.id, status: i.status, message: i.message, to: i.to, toVideo: i.toVideo })), moves: r.moves, projects: r.projects, unused, done: r.done, failed: r.failed, cancelled: r.cancelled };
}
/** Annule le dernier rangement, ou tous (`all`) : le disque redevient comme avant le tout premier. */
export async function diskUndo(root: string, all = false, onProg?: (p: DkProgress) => void): Promise<DkUndoReport> {
  if (!isTauri) return mockUndo(root);
  const job = newJob(root);
  return follow(root, job, onProg, () => invoke<DkUndoReport>("diskorg_undo", { root, job, all }));
}
/** Claude lit les dossiers et pose ses questions (aucune : tout est clair pour lui). */
export async function diskInterview(key: string, root: string): Promise<DkInterview> {
  if (!isTauri) return later(() => mockInterview(root), 900);
  const job = newJob(root);
  return follow(root, job, undefined, () => invoke<DkInterview>("diskorg_interview", { key, root, job }));
}
/** Garde les réponses ; renvoie le nombre de groupes que Claude doit classer de nouveau. */
export async function diskAnswer(root: string, answers: DkAnswer[], about?: string): Promise<number> {
  if (!isTauri) return later(() => mockAnswer(root, answers, about), 150);
  return invoke<number>("diskorg_answer", { root, answers, about });
}
/** Ce que Claude sait déjà : [ce qu'il a compris du photographe, réponses pour ce disque]. */
export async function diskProfile(root: string): Promise<[string, DkAnswer[]]> {
  if (!isTauri) return later(() => [mock.about, mock.answers.get(root) ?? []] as [string, DkAnswer[]], 50);
  return invoke<[string, DkAnswer[]]>("diskorg_profile", { root });
}
export async function diskForgetAnswers(root: string): Promise<void> {
  if (!isTauri) { mock.answers.delete(root); return; }
  await invoke<void>("diskorg_forget_answers", { root });
}
export async function diskPending(): Promise<DkPending[]> {
  if (!isTauri) return later(() => mockPending(), 50);
  const list = await invoke<RsPending[]>("diskorg_pending", {});
  return list.map((p) => ({ root: p.root, drive: p.name, todo: p.todo, done: p.done, failed: p.failed, updated: 0 }));
}
/** État du disque pour le menu (rapide : ne relit pas le disque). */
export async function diskNews(root: string): Promise<DkNews> {
  if (!isTauri) return later(() => ({ harmonized: mock.harmonized.has(root), lastRun: mock.harmonized.get(root) ?? null, count: 0, canUndo: mock.journal.has(root), runs: mock.journal.has(root) ? 1 : 0, hasPlan: mock.plans.has(root) || mock.data.has(root) }), 50);
  const i = await invoke<RsInfo>("diskorg_info", { root });
  return { harmonized: i.convention, lastRun: i.lastRun || null, count: 0, canUndo: i.canUndo, runs: i.runs, hasPlan: !!i.phase, phase: i.phase };
}
/** Abandonne le plan du disque (rien ne bouge ; l'annulation des rangements déjà faits reste possible). */
export async function diskForget(root: string): Promise<void> {
  if (!isTauri) { mock.plans.delete(root); mock.data.delete(root); return later(() => undefined, 50); }
  await invoke<void>("diskorg_forget", { root });
}
/** Analyse déjà faite mais pas encore classée (fenêtre fermée à l'estimation, classement arrêté). */
export async function diskScanned(root: string): Promise<DkInventory | null> {
  if (!isTauri) return later(() => (mock.data.has(root) && !mock.plans.has(root) ? mock.data.get(root)!.inventory : null), 50);
  const info = await invoke<RsInfo>("diskorg_info", { root }).catch(() => null);
  if (info?.phase !== "scanned") return null;
  const units = (await allUnits(root).catch(() => [] as RsUnit[])).map(unitOf);
  if (!units.length) return null;
  return { root, drive: base(root), scannedAt: info.scannedAt || Date.now(), units, files: units.reduce((n, u) => n + filesOf(u.counts), 0), size: units.reduce((n, u) => n + u.size, 0), dirs: 0, skipped: 0, incremental: false };
}

// ---------- petits outils ----------

/** Prix en dollars par jeton (entrée, sortie) : Fable 5.2 = 8 $/40 $, Opus 5.5 = 4 $/20 $ par million (Haiku 5.5 = 0,10 $/0,50 $, tri des photos). */
const PRICES = { fable: [8 / 1e6, 40 / 1e6], opus: [4 / 1e6, 20 / 1e6] } as const;
const modelLabel = () => (settings.organizeModel === "opus" ? "Opus 5.5" : "Fable 5.2");
/** Environ, pour parler en francs CFA. */
export const FCFA_PER_USD = 600;
const ROW_H = 64;
const LOW = 0.6;

const sepOf = (p: string) => (p.includes("\\") && !p.includes("/") ? "\\" : "/");
const isInside = (p: string, parent: string) => p === parent || p.startsWith(parent + sepOf(parent));
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const relOf = (root: string, p: string) => (p === root ? "" : isInside(p, root) ? p.slice(root.length + 1) : p);
const later = <T>(f: () => T, ms: number) => new Promise<T>((r) => setTimeout(() => r(f()), ms));
const fmtN = (n: number) => n.toLocaleString("fr-FR");
const filesOf = (c: DkCounts) => c.raw + c.image + c.video + c.other;
const yearOf = (i: DkItem) => (i.date ?? i.dateFrom ?? "").slice(0, 4) || "Sans date";
const moves = (i: DkItem) => !!(i.to || i.toVideo);
const isLow = (i: DkItem) => i.confidence < LOW;
/** Mariage ou événement laissé en place : le photographe dit quel client c'est, on ne devine pas. */
const isWaiting = (i: DkItem) => (i.category === "mariage" || i.category === "evenement") && !moves(i) && !i.placed && i.status !== "done" && i.kind !== "logiciel";
/** Les caractères interdits par Windows ou macOS deviennent des espaces ; pas de point ni d'espace au bout. */
export const cleanName = (s: string) => s.replace(/[\/\\:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").replace(/^[\s.]+|[\s.]+$/g, "");

export function usdOf(e: DkEstimate): number {
  const [pin, pout] = PRICES[settings.organizeModel === "opus" ? "opus" : "fable"];
  return e.usd ?? e.inputTokens * pin + e.outputTokens * pout;
}
export function fmtCost(usd: number): string {
  if (usd < 0.01) return "moins de 0,01 $";
  const fcfa = Math.max(10, Math.round((usd * FCFA_PER_USD) / 10) * 10);
  return `≈ ${usd.toFixed(2).replace(".", ",")} $ (environ ${fmtN(fcfa)} FCFA)`;
}

export const CAT_LABEL: Record<DkCategory, string> = { client: "Clients", mariage: "Mariages", evenement: "Événements", perso: "Perso", retouche: "Retouches", divers: "À trier" };
const CAT_ONE: Record<DkCategory, string> = { client: "Client", mariage: "Mariage", evenement: "Événement", perso: "Perso", retouche: "Retouches", divers: "À trier" };
const CAT_ICON: Record<DkCategory, string> = { client: "◆", mariage: "♥", evenement: "★", perso: "✦", retouche: "✎", divers: "?" };
const CAT_TONE: Record<DkCategory, string> = { client: "var(--sky, #4aa3f0)", mariage: "var(--pink, #ec5f9c)", evenement: "var(--amber, #f2a93b)", perso: "var(--teal, #2fb8a6)", retouche: "var(--purple, #9b6ad6)", divers: "var(--slate, #8a93a6)" };
const CATS: DkCategory[] = ["client", "mariage", "evenement", "perso", "retouche", "divers"];
const KIND_LABEL: Record<DkKind, string> = { captureone: "Capture One", lightroom: "Lightroom", projet: "Projet", seance: "Séance", vrac: "En vrac", logiciel: "Bibliothèque (reste en place)", divers: "Divers" };

function countsText(c: DkCounts): string {
  return [c.raw && `${fmtN(c.raw)} RAW`, c.image && `${fmtN(c.image)} photo${c.image > 1 ? "s" : ""}`, c.video && `${fmtN(c.video)} vidéo${c.video > 1 ? "s" : ""}`, c.other && `${fmtN(c.other)} autre${c.other > 1 ? "s" : ""}`]
    .filter(Boolean).join(" · ") || "vide";
}
function datesText(a: string | null, b: string | null): string {
  const f = (s: string) => new Date(s + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
  if (!a) return "date inconnue";
  return !b || a === b ? f(a) : `du ${f(a)} au ${f(b)}`;
}

/** Met à la corbeille seulement les dossiers vérifiés vides à l'instant (aucun fichier, même plus bas). */
async function trashEmpty(dirs: string[]): Promise<number> {
  if (!isTauri) return later(() => dirs.length, 300);
  const empty: string[] = [];
  for (const d of dirs) {
    try { if ((await api.dirStats(d)).files === 0) empty.push(d); } catch { /* disparu ou illisible : on n'y touche pas */ }
  }
  return empty.length ? binFiles(empty) : 0;
}
/** Comme replaceChildren, sans les vides (null, false…). */
function put(el: Element, ...kids: (Node | string | null | undefined | false)[]) {
  el.replaceChildren(...kids.filter((k): k is Node | string => k !== null && k !== undefined && k !== false));
}
const fsChanged = () => window.dispatchEvent(new Event("planche:fs-changed"));
/** Rend la main à la fenêtre de rangement déjà ouverte (ou réduite) de ce disque. */
function showOpened(root: string): boolean {
  opened.get(root)?.();
  return opened.has(root);
}

function volumeOf(root: string): Volume | undefined { return app.volumes.find((v) => v.path === root); }
function driveName(root: string): string { const v = volumeOf(root); return v?.config?.name ?? v?.name ?? base(root); }

// ---------- points d'entrée ----------

/** Vrai si le chemin est la racine d'un disque connu (pas une carte mémoire). */
export function isDriveRoot(path: string): boolean { return app.volumes.some((v) => v.path === path && !v.isCard); }

/** Entrées de menu pour un disque (clic droit dans la barre latérale ou menu de la barre d'outils). */
export function diskOrganizerMenuItems(root: string, news?: DkNews | null): MenuItem[] {
  const card = app.volumes.find((v) => v.path === root)?.isCard;
  return [
    { label: "✨ Ranger tout le disque avec Claude…", disabled: !!card, action: () => void openDiskOrganizer(root) },
    { label: news?.count ? `Ranger les nouveautés (${fmtN(news.count)})…` : "Ranger les nouveautés…", disabled: !!card || !news?.harmonized, action: () => void openDiskOrganizer(root, { incremental: true }) },
    { label: "🔭 Faire de la place…", disabled: !!card, action: () => { if (showOpened(root)) toast("Fermez d'abord la fenêtre de rangement de ce disque."); else void openMenage(root); } },
    { label: "🧹 Supprimer les doublons…", disabled: !!card, action: () => { if (showOpened(root)) toast("Fermez d'abord la fenêtre de rangement de ce disque."); else openDedupe(root); } },
    ...(news?.canUndo ? [{ label: "↩ Revenir au disque d'origine…", action: () => void undoLastDiskRun(root, true) }] : []),
    ...(news?.canUndo && (news.runs ?? 1) > 1 ? [{ label: "Annuler seulement le dernier rangement…", action: () => void undoLastDiskRun(root) }] : []),
    ...(news?.hasPlan ? [{ label: "Abandonner le plan de rangement…", action: () => void forgetDiskPlan(root) }] : []),
  ];
}

/** « Abandonner ce plan » : le plan préparé est oublié, rien ne bouge sur le disque. */
async function forgetDiskPlan(root: string, after?: () => void): Promise<void> {
  if (!after && showOpened(root)) { toast("Le rangement de ce disque est ouvert : utilisez le bouton dans sa fenêtre."); return; }
  if (!(await confirmBox("Abandonner ce plan ?", `Le plan de rangement préparé pour « ${driveName(root)} » est oublié. Rien ne bouge sur le disque. Ce qui a déjà été rangé reste rangé (et peut toujours être annulé).`, "Abandonner le plan", true))) return;
  try { await diskForget(root); toast("Plan abandonné. Rien n'a bougé.", "ok"); after?.(); }
  catch (e) { toast("Impossible d'abandonner le plan : " + e, "err", 8000); }
}

const undoAsk = (drive: string, all: boolean): [string, string, string] => all
  ? ["Revenir au disque d'origine ?", `Tout ce que Studio 8 a rangé sur « ${drive} » retourne à sa toute première place, comme avant le premier rangement. Les dossiers d'origine qui n'existent plus sont recréés. Aucune photo ni vidéo n'est supprimée.`, "Revenir à l'origine"]
  : ["Annuler le dernier rangement ?", `Tous les dossiers déplacés lors du dernier passage sur « ${drive} » retournent où ils étaient juste avant. Les dossiers créés par le rangement sont retirés s'ils sont vides. Aucun fichier n'est supprimé.`, "Annuler le rangement"];

/** Demande l'accord, puis annule. Rend vrai si l'annulation a eu lieu. `ui` : la fenêtre de rangement
 *  montre elle-même l'avancement. */
async function undoRuns(root: string, all: boolean, ui?: { start: () => void; prog: (p: DkProgress) => void; end: (text: string, failed: boolean) => void }): Promise<boolean> {
  const wait = () => { if (runningJobs > 0) toast("Une copie ou un import est en cours : attendez la fin.", "err", 7000); return runningJobs > 0; };
  const drive = driveName(root);
  const [title, text, ok] = undoAsk(drive, all);
  if (wait() || !(await confirmBox(title, text, ok, true)) || wait()) return false;
  ui?.start();
  try {
    const u = await runJob(`${all ? "Retour au disque d'origine" : "Annulation du rangement"} · ${drive}`, () => diskUndo(root, all, ui?.prog), (u) => `${plural(u.restored, "élément")} remis en place`, !!ui);
    ui?.end(undoText(u), u.failed.length > 0);
    followMoves(u.moves);
    fsChanged();
    toast(undoText(u), u.failed.length ? "err" : "ok", 10000);
    if (u.missing?.length) showMissing(u.missing);
    return true;
  } catch (e) { ui?.end("Annulation incomplète : " + e, true); toast("Annulation incomplète : " + e, "err", 8000); return false; }
}

/** Ce qui n'a pas pu revenir parce qu'il n'est plus sur le disque. */
function showMissing(list: string[]) {
  const m = modal("Des fichiers ne sont plus sur le disque");
  m.body.append(
    h("p", `${plural(list.length, "élément")} n'${list.length > 1 ? "ont" : "a"} pas pu revenir : supprimé${list.length > 1 ? "s" : ""} ou déplacé${list.length > 1 ? "s" : ""} ailleurs depuis le rangement. Regardez dans la corbeille. Voici leur place d'origine :`),
    h("div.dk-unused", ...list.slice(0, 300).map((p) => h("div.small.dk-ellip", p))),
    ...(list.length > 300 ? [h("p.small.muted", `… et ${fmtN(list.length - 300)} autres`)] : []));
  m.foot.append(h("button.primary", { onclick: () => m.close() }, "J'ai compris"));
}

/** Depuis le menu : `all` = « Revenir au disque d'origine », sinon seulement le dernier passage. */
export async function undoLastDiskRun(root: string, all = false): Promise<void> {
  if (showOpened(root)) { toast("Le rangement de ce disque est ouvert : utilisez le bouton dans sa fenêtre."); return; }
  await undoRuns(root, all);
}

/** Message après une annulation (ce qui n'a pas pu revenir peut être réessayé). */
function undoText(u: DkUndoReport): string {
  return `Annulé : ${plural(u.restored, "élément")} remis à ${u.restored > 1 ? "leur" : "sa"} place` +
    (u.failed.length ? `. ${u.failed.length} impossible(s) (place d'origine occupée ?) : libérez-la, puis relancez` : "") +
    (u.kept?.length ? `. ${plural(u.kept.length, "fiche projet")} gardée${u.kept.length > 1 ? "s" : ""} (galerie, notes…)` : "") + ".";
}

/** Au démarrage : propose de reprendre un rangement interrompu (coupure, fermeture) sur un disque branché. */
export async function checkPendingDiskPlans(): Promise<void> {
  let list: DkPending[];
  try { list = await diskPending(); } catch { return; }
  for (const p of list) {
    if (p.todo <= 0 || opened.has(p.root)) continue;
    toast(`Le rangement du disque « ${p.drive} » a été interrompu : ${plural(p.todo, "groupe")} ${p.todo > 1 ? "restent" : "reste"} à ranger.`, "info", 30000,
      { label: "Reprendre", run: () => void openDiskOrganizer(p.root) });
  }
}

// ---------- examen au branchement ----------
// Dès qu'un disque arrive (et une fois au démarrage), un examen RAPIDE sans Claude (8 s au plus,
// src-tauri/src/diskcheck.rs) compte ce qui n'est pas rangé selon l'organisation du studio. S'il y a
// quelque chose, une fenêtre propose « Examiner et ranger » (le rangement complet avec Claude).
// Une seule fenêtre à la fois : les disques arrivés en même temps attendent leur tour.

/** Résultat de l'examen rapide (commande `disk_quick_check`). */
export interface DkQuick {
  photos: number; videos: number;
  misplacedPhotos: number; misplacedVideos: number;
  videosInPhotos: number; photosInVideos: number; loose: number;
  mixedProjects: number; oldFormat: number;
  /** Examen coupé par la limite de temps : les chiffres sont des minimums. */
  partial: boolean;
  registered: boolean; role: string; name: string;
}

export async function diskQuickCheck(root: string): Promise<DkQuick> {
  if (!isTauri) { const { mock } = await import("./mock"); return mock("disk_quick_check", { path: root }) as Promise<DkQuick>; }
  return invoke<DkQuick>("disk_quick_check", { path: root });
}

/** Quelque chose à ranger ? */
export const quickNeedsWork = (q: DkQuick) => q.misplacedPhotos + q.misplacedVideos + q.mixedProjects + q.oldFormat > 0;

/** Disque système (jamais examiné) : « / » sur Mac, « C:\ » sur Windows. */
export const isSystemDisk = (path: string) => path === "/" || /^[cC]:[\\/]?$/.test(path);

/** Le disque de l'ordinateur, ses dossiers système ou le dossier personnel entier : jamais rangés
 *  (le moteur le refuse aussi, voir refuse_system). */
export function isSystemPlace(path: string): boolean {
  const c = path.replace(/\\/g, "/").toLowerCase().split("/").filter(Boolean);
  if (c[0] === "c:") return c.length === 1 || /^(windows|program|\$)/.test(c[1]) || (c[1] === "users" && c.length <= 3);
  if (!c.length || (c[0] === "volumes" && c.length === 1) || (c[0] === "users" && c.length <= 2)) return true;
  return ["system", "library", "applications", "bin", "sbin", "usr", "etc", "opt", "cores", "dev"].includes(c[0]);
}

/** Demandé sur le disque de l'ordinateur : on propose les vrais disques, branchés en ce moment. */
export function chooseDisk(): void {
  const m = modal("Quel disque ranger ?");
  const disks = app.volumes.filter((v) => !v.isCard && !isSystemPlace(v.path));
  m.body.append(
    h("p", "Ici, c'est l'ordinateur lui-même (ses logiciels), pas un disque de photos. Studio 8 n'y range rien."),
    disks.length ? h("p.muted", "Choisissez le disque à ranger :") : h("p.muted", "Aucun disque de photos n'est branché. Branchez-le, puis recommencez."),
    h("div", { style: "display:flex;flex-direction:column;gap:8px" }, ...disks.map((v) =>
      h("button.primary", { onclick: () => { m.close(); void openDiskOrganizer(v.path); } }, `✨ Ranger ${v.config?.name ?? v.name}`))));
  m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"));
}

/** Clés « Ne plus demander » d'un disque : l'id de sa fiche, ou avant l'enregistrement son nom ET son
 *  chemin (« Untitled|/Volumes/Untitled ») : deux disques neufs du même nom ne sont pas confondus. Les
 *  anciennes clés (nom seul) restent lues pour un disque enregistré (nom de sa fiche). */
const examKey = (v: Volume) => v.config?.id ?? `${v.name}|${v.path}`;
const examKeys = (v: Volume) => [v.config?.id, v.config?.name, `${v.name}|${v.path}`].filter((k): k is string => !!k);
export const examSkipped = (v: Volume) => examKeys(v).some((k) => settings.diskExamSkip.includes(k));

/** Phrase de la fenêtre : « 1 240 photos et 86 vidéos à classer, 12 projets mélangent photos et vidéos ». */
export function quickText(q: DkQuick): string {
  const atLeast = q.partial ? "au moins " : "";
  const parts: string[] = [];
  const pv = [q.misplacedPhotos && plural(q.misplacedPhotos, "photo"), q.misplacedVideos && plural(q.misplacedVideos, "vidéo")].filter(Boolean).join(" et ");
  if (pv) parts.push(`${atLeast}${pv} à classer`);
  if (q.mixedProjects) parts.push(`${q.mixedProjects > 1 ? `${fmtN(q.mixedProjects)} projets mélangent` : "1 projet mélange"} photos et vidéos`);
  if (q.oldFormat) parts.push(`${q.oldFormat > 1 ? `${fmtN(q.oldFormat)} projets sont` : "1 projet est"} encore dans l'ancien rangement (semaines, 01_RAW…)`);
  return parts.join(", ");
}

/** `onRegistered` : le disque vient d'être enregistré depuis la fenêtre. `otherwise` : aucune fenêtre
 *  d'examen n'a été montrée (disque déjà rangé, « Ne plus demander »…) ; attendu avant le disque suivant. */
type ExamJob = { root: string; onRegistered?: () => void; otherwise?: () => Promise<void> | void };
const examQueue: ExamJob[] = [];
const examQueued = new Set<string>();
let examRunning: Promise<void> | null = null;

/** Met un disque dans la file d'examen. Rend une promesse résolue quand la file est vide. */
export function queueDiskExam(root: string, hooks: Omit<ExamJob, "root"> = {}): Promise<void> {
  if (!examQueued.has(root)) { examQueued.add(root); examQueue.push({ root, ...hooks }); }
  if (!examRunning) examRunning = (async () => {
    try {
      while (examQueue.length) {
        const j = examQueue.shift()!;
        let shown = false;
        try { shown = await examOne(j); } catch { /* disque débranché, illisible… */ }
        try { if (!shown) await j.otherwise?.(); } catch { /* rien */ }
        examQueued.delete(j.root);
      }
    } finally { examRunning = null; }
  })();
  return examRunning;
}

/** Une fenêtre de rangement ou d'examen est ouverte, ou un examen tourne ou attend dans la file :
 *  le nettoyage des dossiers vides attendra. */
export const diskWindowOpen = () => opened.size > 0 || examShown > 0 || examRunning !== null || examQueue.length > 0;
/** Attend la fin de la file d'examen (rien à attendre : résolue tout de suite). */
export const diskExamIdle = (): Promise<void> => examRunning ?? Promise.resolve();
/** Fenêtres « Ranger ce disque ? » ouvertes. */
let examShown = 0;

/** Rend vrai si la fenêtre a été montrée (quelle que soit la réponse). */
async function examOne(job: ExamJob): Promise<boolean> {
  const { root } = job;
  const v0 = volumeOf(root);
  if (!v0 || v0.isCard || isSystemDisk(root) || examSkipped(v0) || opened.has(root)) return false;
  if (!v0.config && settings.ignoredDrives.includes(v0.name + "|" + v0.path)) return false;
  // Sans clé Claude, « Examiner et ranger » ne pourrait rien faire : la fenêtre reviendrait à chaque branchement.
  if (isTauri && !settings.claudeKey.trim()) return false;
  // Un rangement en cours ou un plan en attente sur ce disque : checkPendingDiskPlans s'en occupe.
  const pending = await diskPending().catch(() => [] as DkPending[]);
  if (pending.some((p) => p.root === root && p.todo > 0)) return false;
  // Plan en attente (classé) ou rangement en cours : on ne réexamine pas. Un rangement terminé
  // (« applied ») n'empêche pas l'examen : du vrac a pu arriver depuis.
  if (v0.config) { const n = await diskNews(root).catch(() => null); if (n?.phase === "classified" || n?.phase === "applying") return false; }
  const q = await diskQuickCheck(root);
  if (!quickNeedsWork(q)) return false;
  const v = volumeOf(root);
  if (!v || opened.has(root)) return false;
  await showExam(v, q, job.onRegistered);
  return true;
}

function showExam(v: Volume, q: DkQuick, onRegistered?: () => void): Promise<void> {
  examShown++;
  return new Promise<void>((done) => {
    const root = v.path;
    let registered = !!v.config;
    let go = false;
    const m = modal("Ranger ce disque ?", { onClose: () => { examShown = Math.max(0, examShown - 1); done(); if (go) void openDiskOrganizer(root, { autostart: true }); } });
    m.el.classList.add("dk-exam");
    const name = v.config?.name ?? v.name;
    const extra = [
      q.videosInPhotos && `${plural(q.videosInPhotos, "vidéo")} rangée${q.videosInPhotos > 1 ? "s" : ""} dans des dossiers photo`,
      q.photosInVideos && `${plural(q.photosInVideos, "photo")} rangée${q.photosInVideos > 1 ? "s" : ""} côté vidéos`,
      q.loose && `${plural(q.loose, "fichier")} en vrac`,
    ].filter(Boolean).join(" · ");
    const regBox = h("div.card.soft");
    const goBtn = h("button.primary.dk-cta", { onclick: () => { if (!registered) return; go = true; m.close(); } }, "Examiner et ranger") as HTMLButtonElement;
    const renderReg = () => {
      goBtn.disabled = !registered;
      if (registered) { regBox.remove(); return; }
      const cur = volumeOf(root) ?? v;
      put(regBox,
        h("p.small", { style: "margin:0 0 6px" }, "Ce disque n'est pas encore enregistré dans Studio 8. Dites d'abord à quoi il sert :"),
        rolePicker(cur, async () => { registered = true; onRegistered?.(); renderReg(); }),
        h("p.small.muted", { style: "margin:6px 0 0" }, "Baladeur : disque de travail qui se déplace. Archive : disque fixe où l'on garde les projets livrés."));
    };
    m.body.append(
      h("p", "Le disque ", h("b", name), " n'est pas rangé selon votre organisation : ", quickText(q), "."),
      extra ? h("p.small.muted", extra + (q.partial ? " (examen rapide : le disque est grand, il y en a sans doute plus)." : "")) : null,
      h("p", "Claude peut tout examiner et vous proposer un rangement complet : photos d'un côté, vidéos de l'autre, clients par mois, modèles par nom, et vos retouches dans un dossier à part. Les mariages et événements restent en place : c'est vous qui dites à quel client ils sont. ",
        h("b", "Rien ne bouge sans votre accord, et tout s'annule.")),
      regBox);
    renderReg();
    m.foot.append(
      h("button", { title: "Ne plus proposer d'examiner ce disque quand il est branché (toujours possible par un clic droit sur le disque)",
        onclick: () => { const k = examKey(volumeOf(root) ?? v); if (!settings.diskExamSkip.includes(k)) { settings.diskExamSkip.push(k); saveSettings(); } m.close(); } }, "Ne plus demander pour ce disque"),
      h("button", { onclick: () => m.close() }, "Plus tard"),
      goBtn);
  });
}

/** Fenêtres de rangement ouvertes ou en arrière-plan : disque -> la remettre à l'écran. */
const opened = new Map<string, () => void>();

// ---------- fenêtre ----------

const STEPS = ["Analyse du disque", "Vos explications", "Classement avec Claude", "Vérifier le plan", "Ranger"];

/** `autostart` : l'utilisateur a déjà dit oui (fenêtre de l'examen au branchement) : l'analyse démarre
 *  tout de suite, sans la page d'explication (un plan ou une analyse déjà faits sont toujours proposés). */
export async function openDiskOrganizer(root: string, opts: { incremental?: boolean; autostart?: boolean } = {}): Promise<void> {
  if (isTauri && !settings.claudeKey) { toast("Ajoutez votre clé API Anthropic dans Réglages → Claude", "err", 6000); return; }
  if (showOpened(root)) return;
  if (isSystemPlace(root)) { chooseDisk(); return; }
  if (volumeOf(root)?.isCard) { toast("C'est une carte mémoire : importez-la plutôt.", "err"); return; }
  opened.set(root, () => bg.show());
  const incremental = !!opts.incremental;
  const drive = driveName(root);
  let pendingEdits = new Map<string, DkEdit>();
  let editTimer = 0;

  const m = modal(`${incremental ? "Ranger les nouveautés" : "✨ Ranger tout le disque"} · ${drive}`, { wide: true, onClose: () => { void flushEdits(); opened.delete(root); } });
  m.el.classList.add("dk-modal");
  const stepper = h("div.dk-steps");
  const body = h("div.dk-body");
  m.body.append(stepper, body);
  const setStep = (n: number) => put(stepper, ...STEPS.map((s, i) =>
    h("div.dk-step" + (i + 1 === n ? ".on" : i + 1 < n ? ".past" : ""), h("span.dk-num", i + 1 < n ? "✓" : String(i + 1)), h("span", s))));

  // Pendant un travail, fermer la fenêtre la met en arrière-plan : l'application reste utilisable.
  const bg = background(m, `Rangement · ${drive}`);
  /** Annulation depuis cette fenêtre : l'avancement s'affiche à la place, puis tout revient en cas d'échec. */
  async function undoHere(all: boolean) {
    const [b0, f0] = [[...body.childNodes], [...m.foot.childNodes]] as Node[][];
    let started = false;
    const prog = progressBar();
    const ok = await undoRuns(root, all, {
      start: () => {
        started = true;
        bg.start(all ? "Retour au disque d'origine…" : "Annulation du rangement…");
        put(body, h("div.card.dk-big", h("b", all ? "Retour au disque d'origine…" : "Annulation du rangement…"), prog.el));
        put(m.foot, bg.button());
      },
      prog: (p) => { prog.set(p.done, p.total, p.name ? base(p.name) : undefined); bg.progress(p.done, p.total); },
      end: (t, failed) => bg.end(t, failed),
    });
    // Retour à l'origine : on n'enchaîne pas sur le plan qu'on vient d'annuler.
    if (ok && all) m.close();
    else if (ok) await afterUndo();
    else if (started) { body.replaceChildren(...b0); m.foot.replaceChildren(...f0); }
  }
  const closeBtn = (label = "Fermer") => h("button", { onclick: () => m.close() }, label);

  // Les enregistrements passent l'un après l'autre : un second n'écrase pas le premier.
  let inflight: Promise<unknown> = Promise.resolve();
  function flushEdits(): Promise<DkItem[]> {
    clearTimeout(editTimer);
    const p = inflight.then(async () => {
      if (!pendingEdits.size) return [] as DkItem[];
      const edits = [...pendingEdits.values()];
      pendingEdits = new Map();
      try { return await diskUpdate(root, edits); }
      catch (e) { toast("Modification non enregistrée : " + e, "err", 8000); return [] as DkItem[]; }
    });
    inflight = p.catch(() => undefined);
    return p;
  }

  // Un plan pas terminé ? On propose de le reprendre.
  let existing: DkPlan | null = null;
  if (!incremental) {
    try { existing = await diskPlan(root); } catch { existing = null; }
  }
  const left = existing?.items.filter((i) => i.selected && moves(i) && i.status !== "done").length ?? 0;
  const doneN = existing?.items.filter((i) => i.status === "done").length ?? 0;
  if (existing && (left || doneN)) {
    setStep(4);
    put(body,
      h("div.card.soft.dk-big",
        h("b", doneN && left ? "Un rangement de ce disque est en cours." : doneN ? "Ce disque a déjà été rangé avec Studio 8." : "Un plan de rangement est prêt pour ce disque."),
        h("p.small.muted", { style: "margin:6px 0 0" },
          [doneN && `${plural(doneN, "groupe")} déjà rangé${doneN > 1 ? "s" : ""}`, left && `${plural(left, "groupe")} encore à ranger`].filter(Boolean).join(" · "),
          `. Plan préparé le ${new Date(existing.created).toLocaleDateString("fr-FR")}.`)),
      h("p.muted", existing.outdated
        ? "Ce plan a été préparé par une ancienne version de l'application, avec d'autres règles : il ne peut plus être lancé. Réanalysez le disque pour avoir un plan à jour."
        : "Vous pouvez reprendre ce plan là où il s'est arrêté, ou tout réanalyser (utile si vous avez ajouté beaucoup de fichiers depuis)."));
    const plan = existing;
    put(m.foot, closeBtn(),
      h("button", { onclick: () => void forgetDiskPlan(root, () => step1()) }, "Abandonner ce plan"),
      doneN ? h("button", { onclick: () => void undoHere(true) }, "↩ Revenir au disque d'origine") : null,
      h("button" + (plan.outdated ? ".primary.dk-cta" : ""), { onclick: () => step1() }, "Tout réanalyser"),
      left && !doneN && !plan.outdated ? h("button", { onclick: () => void stepAsk() }, "Expliquer mes dossiers à Claude") : null,
      plan.outdated ? null : h("button.primary.dk-cta", { onclick: () => step3(plan) }, left ? "Reprendre le rangement" : "Voir le plan"));
  } else {
    // Analyse déjà faite (fenêtre fermée à l'estimation, classement arrêté) : pas besoin de tout relire.
    const scanned = incremental ? null : await diskScanned(root).catch(() => null);
    if (scanned) {
      setStep(3);
      put(body,
        h("div.card.soft.dk-big", h("b", "L'analyse de ce disque est déjà faite."),
          h("p.small.muted", { style: "margin:6px 0 0" }, `${plural(scanned.units.length, "groupe")} trouvé${scanned.units.length > 1 ? "s" : ""} le ${new Date(scanned.scannedAt).toLocaleDateString("fr-FR")}. Ce que Claude a déjà classé est gardé : rien n'est payé deux fois.`)),
        h("p.muted", "Continuez vers l'estimation du coût, ou réanalysez tout si vous avez ajouté beaucoup de fichiers depuis."));
      put(m.foot, closeBtn(),
        h("button", { onclick: () => step1() }, "Tout réanalyser"),
        h("button", { onclick: () => void stepAsk(scanned) }, "Expliquer mes dossiers à Claude"),
        h("button.primary.dk-cta", { onclick: () => void step2(scanned) }, "Continuer : estimation du coût"));
    } else if (opts.autostart) void runScan();
    else step1();
  }

  // ----- 1. Analyse -----
  function step1() {
    setStep(1);
    const ex = (s: string) => h("div.dk-tree-ex", folderIcon(base(s), "s"), s);
    put(body,
      h("div.card.soft.dk-big",
        incremental
          ? h("div", h("b", "Studio 8 cherche ce qui a été ajouté sur « " + drive + " » depuis le dernier rangement"), " et qui n'est pas encore à sa place. Le reste n'est pas touché.")
          : h("div", h("b", "Studio 8 va lire tout le disque « " + drive + " »"), ", regrouper vos fichiers par séance, puis Claude proposera un nom et une place pour chaque groupe.")),
      h("div.dk-cols",
        h("div",
          h("h3", "Ce qui est sûr"),
          h("ul.dk-safe",
            h("li", h("b", "Rien ne bouge"), " avant votre clic sur « Ranger » (étape 5). Vous relisez tout avant."),
            h("li", "Aucun fichier n'est ", h("b", "supprimé"), " ni ", h("b", "écrasé"), ". Les doublons s'enlèvent à part, avec « Supprimer les doublons »."),
            h("li", "Les sessions ", h("b", "Capture One"), " et catalogues ", h("b", "Lightroom"), " bougent en entier : ils continuent de marcher."),
            h("li", "Les ", h("b", "mariages et événements"), " restent où ils sont : vous dites vous-même à quel client ils sont."),
            h("li", "Tout reste sur le même disque : c'est ", h("b", "instantané"), ", rien n'est copié."),
            h("li", "Vous pouvez ", h("b", "mettre en pause"), ", reprendre plus tard, et ", h("b", "annuler"), " le rangement."))),
        h("div",
          h("h3", "Le rangement final"),
          h("div.dk-tree-box",
            ...(() => {
              // Même rangement que le disque (règle par défaut si rien n'est réglé).
              const l = app.volumes.find((v) => v.path === root)?.config?.layout;
              const day = "2026-12-12", cat = (k: string, d: string) => l?.categories.find((c) => c.key === k)?.folder ?? d;
              const way = (parts: string[]) => h("div.dk-ind", ex(parts.join(" › ")));
              return [
                ex(l?.photos ?? "PHOTOS"),
                way([cat("client", "CLIENTS"), ...shootFolderPath(day, "Awa", l, "client")]),
                way([cat("mariage", "MARIAGES"), ...shootFolderPath(day, "Stella", l, "mariage")]),
                way([cat("perso", "PERSO"), ...shootFolderPath(day, "Awa", l, "perso")]),
                way([cat("evenement", "EVENEMENTS"), ...shootFolderPath(day, "Stella", l, "evenement")]),
                ex(l?.videos ?? "VIDEOS"), h("div.dk-ind.muted.small", "pareil pour les vidéos, avec le même nom"),
                ex(exportFolderPath(day, "Awa", l)[0]), way(exportFolderPath(day, "Awa", l).slice(1)),
                ex(exportFolderPath(day, "Awa", l, true)[0]), h("div.dk-ind.muted.small", "vos vidéos finales"),
              ];
            })()),
          h("p.small.muted", { style: "margin-top:6px" }, "Vos retouches sont à part : vous pouvez supprimer les photos brutes d'un projet terminé sans les perdre. L'import suit le même rangement."))),
    );
    const go = h("button.primary.dk-cta", { onclick: () => runScan() }, incremental ? "Chercher les nouveautés" : "Analyser le disque") as HTMLButtonElement;
    put(m.foot, closeBtn("Annuler"), go);
  }

  async function runScan() {
    setStep(1);
    const prog = progressBar();
    const t0 = Date.now();
    const note = h("p.small.muted", "Lecture des dossiers… Sur un gros disque, cela peut prendre plusieurs minutes.");
    put(body, h("div.card.dk-big", h("b", incremental ? "Recherche des nouveautés…" : "Analyse du disque…"), prog.el, note));
    const stop = h("button", { onclick: () => { stop.setAttribute("disabled", ""); void diskCancel(root); } }, "Arrêter l'analyse");
    put(m.foot, stop, bg.button());
    bg.start(incremental ? "Recherche des nouveautés…" : "Analyse du disque…", { label: "Arrêter", run: () => void diskCancel(root) });
    try {
      const inv = await diskScan(root, incremental, (p) => {
        prog.set(p.done, p.total, p.name ? base(p.name) : undefined);
        bg.progress(p.done, p.total);
        const s = Math.round((Date.now() - t0) / 1000);
        if (s > 5) note.textContent = `${fmtN(p.done)} dossiers lus en ${s} s. Vous pouvez arrêter : rien n'a bougé.`;
      });
      bg.end("L'analyse est finie : à vous de continuer.");
      if (inv.units.some((u) => !u.placed)) void stepAsk(inv); else void step2(inv);
    } catch (e) {
      const cancelled = /annul|cancel|arrêt/i.test(String(e));
      bg.end(cancelled ? "Analyse arrêtée. Rien n'a bougé." : "L'analyse a échoué.", !cancelled);
      put(body, h("div.card" + (cancelled ? ".soft" : ".err"), cancelled ? "Analyse arrêtée. Rien n'a bougé sur le disque." : "L'analyse a échoué : " + String(e)));
      put(m.foot, closeBtn(), h("button.primary", { onclick: () => runScan() }, "Recommencer"));
    }
  }

  /** Après une annulation : le plan (rien n'est perdu), ou la fenêtre se ferme. */
  async function afterUndo() {
    const p = await diskPlan(root);
    if (p) step3(p); else m.close();
  }

  // ----- 2. Vos explications -----
  /** Le photographe explique ses dossiers, puis répond aux questions de Claude. Tout est gardé. */
  async function stepAsk(inv?: DkInventory) {
    setStep(2);
    const next = async () => {
      const i = inv ?? (await diskScanned(root).catch(() => null));
      if (i) return void step2(i);
      const p = await diskPlan(root);
      if (p) step3(p); else step1();
    };
    const FREE = "Explications du photographe";
    let [about, known] = await diskProfile(root).catch(() => ["", []] as [string, DkAnswer[]]);
    const old = known.find((a) => a.question === FREE)?.answer ?? "";
    const free = h("textarea", { rows: 5, placeholder: "Ex. : « Je suis photographe. Dans PROJET PERSO, ce sont mes shootings à moi. Dans CLIENT, les gens qui m'ont payé. SEDJRAU, c'est une marque, laisse ce dossier où il est. »" }, old) as HTMLTextAreaElement;
    const aboutIn = h("textarea", { rows: 3 }, about) as HTMLTextAreaElement;
    const others = known.filter((a) => a.question !== FREE);
    const save = async () => {
      const text = free.value.trim();
      await diskAnswer(root, text !== old ? [{ folder: "", question: FREE, answer: text }] : [], aboutIn.value.trim() !== about ? aboutIn.value : undefined);
    };
    const run = (f: () => Promise<void>) => async () => { if (bg.busy) return; try { await save(); await f(); } catch (e) { toast(String(e), "err", 8000); } };
    put(body,
      h("div.card.soft.dk-big", h("b", "Avant de ranger, expliquez vos dossiers à Claude."),
        h("p.small.muted", { style: "margin:6px 0 0" }, "Il ne devine plus tout seul : ce que vous dites passe avant les noms de dossiers. C'est gardé pour les prochaines fois. Chaque série de questions est une petite demande payée sur votre compte Anthropic.")),
      h("h3", "Avec vos mots"), h("div.dk-tell", free),
      about ? h("div", h("h3", "Ce que Claude a compris de vous"), h("div.dk-tell", aboutIn), h("p.small.muted", "Vous pouvez corriger ce texte.")) : null,
      others.length ? h("div", h("h3", "Ce que vous avez déjà répondu"),
        h("div.dk-known", ...others.map((a) => h("div.small", a.folder ? h("b", a.folder + " : ") : null, h("span.muted", a.question + " "), a.answer))),
        h("button.mini", { onclick: async () => {
          if (!(await confirmBox("Oublier vos réponses ?", `Claude oublie tout ce que vous avez expliqué pour « ${drive} ».`, "Oublier", true))) return;
          try { await diskForgetAnswers(root); void stepAsk(inv); } catch (e) { toast(String(e), "err", 8000); }
        } }, "Tout oublier")) : null);
    put(m.foot, closeBtn(),
      h("button", { onclick: run(next) }, "Passer les questions"),
      h("button.primary.dk-cta", { onclick: run(() => askRound(next)) }, "Claude, posez vos questions"));
  }

  async function askRound(next: () => Promise<void>) {
    put(body, h("div.card.dk-big", h("div.loading", h("div.spinner"), "Claude lit vos dossiers et prépare ses questions…")));
    const stop = h("button", { onclick: () => { stop.setAttribute("disabled", ""); void diskCancel(root); } }, "Arrêter");
    put(m.foot, stop, bg.button());
    bg.start("Claude prépare ses questions…", { label: "Arrêter", run: () => void diskCancel(root) });
    let r: DkInterview;
    try { r = await diskInterview(settings.claudeKey, root); }
    catch (e) {
      bg.end(/arrêtées/.test(String(e)) ? "Questions arrêtées." : "Claude n'a pas pu poser ses questions.", !/arrêtées/.test(String(e)));
      put(body, h("div.card" + (/arrêtées/.test(String(e)) ? ".soft" : ".err"), String(e)));
      put(m.foot, closeBtn(), h("button", { onclick: () => void next() }, "Continuer sans questions"), h("button.primary", { onclick: () => void askRound(next) }, "Réessayer"));
      return;
    }
    bg.end(r.questions.length ? "Claude a besoin de vos réponses." : "Claude a compris vos dossiers.");
    const aboutIn = h("textarea", { rows: 3 }, r.about) as HTMLTextAreaElement;
    const inputs: [DkQuestion, HTMLTextAreaElement][] = [];
    const card = (q: DkQuestion) => {
      const input = h("textarea", { rows: 1, placeholder: "Ou répondez avec vos mots…", oninput: () => mark() }) as HTMLTextAreaElement;
      const opts = q.options.map((o) => h("button.dk-opt", { onclick: () => { input.value = input.value === o ? "" : o; mark(); } }, o));
      const mark = () => opts.forEach((b, k) => b.classList.toggle("on", input.value === q.options[k]));
      inputs.push([q, input]);
      return h("div.card.dk-q", q.folder ? h("div.dk-q-f", folderIcon(base(q.folder), "s"), h("span.dk-ellip", q.folder)) : null, h("b", q.question), h("div.dk-opts", ...opts), input);
    };
    put(body,
      h("div.card.soft.dk-big", h("b", r.questions.length ? "Claude a besoin de vos réponses." : "✓ Claude a compris vos dossiers."),
        h("p.small.muted", { style: "margin:6px 0 0" }, r.questions.length ? "Cliquez sur une réponse ou écrivez la vôtre. Laissez vide ce que vous ne savez pas." : "Il n'a plus de question. Rien n'a encore bougé.")),
      ...r.questions.map(card),
      r.about ? h("div", h("h3", "Ce que Claude a compris de vous"), h("div.dk-tell", aboutIn), h("p.small.muted", "Vous pouvez corriger ce texte.")) : null);
    body.scrollTop = 0;
    const send = (f: () => Promise<void>) => async () => {
      if (bg.busy) return;
      try {
        await diskAnswer(root, inputs.filter(([, i]) => i.value.trim()).map(([q, i]) => ({ folder: q.folder, question: q.question, answer: i.value })), aboutIn.value.trim() !== r.about ? aboutIn.value : undefined);
        await f();
      } catch (e) { toast(String(e), "err", 8000); }
    };
    if (r.questions.length) put(m.foot, closeBtn(), h("button", { onclick: send(next) }, "Ça suffit, passer au classement"), h("button.primary.dk-cta", { onclick: send(() => askRound(next)) }, "Envoyer mes réponses"));
    else put(m.foot, closeBtn(), h("button.primary.dk-cta", { onclick: send(next) }, "Continuer"));
  }

  // ----- 3. Classement -----
  async function step2(inv: DkInventory) {
    setStep(3);
    if (!inv.units.length || (incremental && inv.units.every((u) => u.placed))) {
      put(body, h("div.card.soft.dk-big", h("b", "✓ Tout est déjà rangé."), h("p.small.muted", { style: "margin:6px 0 0" },
        incremental ? "Aucun nouveau fichier hors de l'arborescence depuis le dernier rangement." : "Aucune photo ni vidéo à ranger sur ce disque.")));
      put(m.foot, closeBtn());
      return;
    }
    const by = (f: (u: DkUnit) => boolean) => inv.units.filter(f).length;
    const stat = (n: number, label: string, hint?: string) => h("div.dk-stat", h("div.dk-stat-n", fmtN(n)), h("div.small", label), hint ? h("div.small.muted", hint) : null);
    const est = h("div.card.dk-big", h("div.loading", h("div.spinner"), "Calcul du coût…"));
    put(body,
      h("div.dk-stats",
        stat(inv.files, "fichiers", fmtSize(inv.size)),
        stat(inv.units.length, "groupes trouvés", "séances, projets, sessions"),
        stat(by((u) => u.placed), "déjà rangés", "ne bougeront pas"),
        stat(by((u) => u.kind === "captureone" || u.kind === "lightroom"), "Capture One / Lightroom", "bougent en entier"),
        stat(by((u) => u.kind === "vrac"), "lots en vrac", "regroupés par jour"),
        stat(inv.units.reduce((s, u) => s + u.dupes, 0), "doublons possibles", "à enlever avec « Supprimer les doublons »")),
      inv.skipped ? h("p.small.muted", `${plural(inv.skipped, "dossier")} système ou illisible${inv.skipped > 1 ? "s" : ""} laissé${inv.skipped > 1 ? "s" : ""} de côté.`) : null,
      est);
    put(m.foot, closeBtn());
    let e: DkEstimate;
    try { e = await diskEstimate(root); }
    catch (err) { put(est, h("div.err", "Calcul impossible : " + err)); return; }
    const usd = usdOf(e);
    put(est,
      h("h3", "Classement"),
      h("div.dk-est",
        h("div", h("span.dk-dot", { style: "background:var(--green)" }), h("b", plural(e.byRules, "groupe")), ` reconnu${e.byRules > 1 ? "s" : ""} tout seul (déjà rangés, noms clairs, Capture One) : gratuit.`),
        h("div", h("span.dk-dot", { style: "background:var(--claude, #d97757)" }), h("b", plural(e.forClaude, "groupe")), " à faire classer par Claude",
          e.forClaude ? ` : ${plural(e.calls, "demande")}${e.thumbs ? `, ${fmtN(e.thumbs)} petite${e.thumbs > 1 ? "s" : ""} vignette${e.thumbs > 1 ? "s" : ""} pour les cas douteux` : ""}.` : ".")),
      e.forClaude ? h("div.dk-cost", "Coût estimé : ", h("b", fmtCost(usd)), h("div.small.muted", `Payé sur votre compte Anthropic (Claude ${e.model || modelLabel()}). L'estimation peut varier un peu : un paquet que Claude n'arrive pas à classer est redécoupé et redemandé (payé une seconde fois).`)) : null,
      h("p.small.muted", { style: "margin:8px 0 0" }, "Claude ne voit que des noms de dossiers, des dates et quelques vignettes. Il propose ; vous vérifiez à l'étape suivante."));
    const go = h("button.primary.dk-cta", { onclick: async () => {
      if (e.forClaude && !(await confirmBox("Lancer le classement ?", `Claude va classer ${plural(e.forClaude, "groupe")} en ${plural(e.calls, "demande")}. Coût estimé : ${fmtCost(usd)}. Rien ne bouge sur le disque.`, "Lancer"))) return;
      void runClassify(e);
    } }, e.forClaude ? `Lancer le classement (${fmtCost(usd).replace(/ \(.*/, "")})` : "Préparer le plan");
    put(m.foot, closeBtn(), go);
  }

  async function runClassify(e: DkEstimate) {
    const prog = progressBar();
    const t0 = Date.now();
    const note = h("p.small.muted", "Claude regarde les groupes, par paquets…");
    put(body, h("div.card.dk-big", h("b", "Classement en cours…"), prog.el, note));
    const stop = h("button", { onclick: () => { stop.setAttribute("disabled", ""); void diskCancel(root); } }, "Arrêter");
    put(m.foot, stop, bg.button());
    bg.start("Claude classe vos dossiers…", { label: "Arrêter", run: () => void diskCancel(root) });
    try {
      const r = await diskClassify(settings.claudeKey, root, (p) => {
        prog.set(p.done, p.total);
        bg.progress(p.done, p.total);
        const s = Math.round((Date.now() - t0) / 1000);
        if (p.done > 0 && p.total > p.done) note.textContent = `Paquet ${p.done} sur ${p.total} · encore ≈ ${Math.max(1, Math.ceil(((Date.now() - t0) / p.done) * (p.total - p.done) / 60000))} min (${s} s écoulées)`;
      });
      const plan = await diskPlan(root);
      if (!plan) throw new Error("plan introuvable");
      if (r.failed) toast(`${plural(r.failed, "groupe")} non classé${r.failed > 1 ? "s" : ""} par Claude : ${r.failed > 1 ? "ils restent" : "il reste"} en place.`, "err", 8000);
      bg.end("Le plan est prêt : relisez-le avant de ranger.");
      step3(plan);
    } catch (err) {
      const cancelled = /annul|cancel|arrêt/i.test(String(err));
      bg.end(cancelled ? "Classement arrêté. Rien n'a bougé." : "Le classement a échoué.", !cancelled);
      put(body, h("div.card" + (cancelled ? ".soft" : ".err"), cancelled ? "Classement arrêté. Rien n'a bougé sur le disque." : "Le classement a échoué : " + String(err)));
      put(m.foot, closeBtn(), h("button.primary", { onclick: () => void runClassify(e) }, "Recommencer"));
    }
  }

  // ----- 4. Vérifier -----
  function step3(plan: DkPlan) {
    setStep(4);
    const items = plan.items;
    const byId = new Map(items.map((i) => [i.id, i]));
    let view: "tree" | "list" | "wait" | "dups" = items.length > 400 ? "tree" : "list";
    const f = { q: "", cat: "" as "" | DkCategory, year: "", low: false, placed: false, c1: false, video: false, dups: false, failed: false, mine: false, sort: "path" };

    // Mariages et événements laissés en place, et ceux dont on vient de dire le client (la ligne reste affichée).
    const waitIds = new Set(items.filter(isWaiting).map((i) => i.id));
    const waiting = () => items.filter(isWaiting).length;

    const summary = h("div.dk-summary");
    const tabs = h("div.seg.dk-tabs");
    const pane = h("div.dk-pane");
    const footInfo = h("span.small.muted.grow");
    put(body,
      h("p.small.muted", { style: "margin:0 0 8px" }, "Mal classé ? Changez le type, le nom ou la date, même sur une ligne déjà rangée, ou dites-le à Claude. Décochez ce que vous ne voulez pas ranger. ",
        h("b", "Rien ne bouge avant « Ranger »."), " Vous pouvez fermer : le plan est gardé."),
      askBox(), summary, tabs, pane);

    const go = h("button.primary.dk-cta", { onclick: () => void doApply() }, "Ranger →") as HTMLButtonElement;
    put(m.foot, footInfo, closeBtn(), go);

    // --- dire à Claude ce qui est mal classé ---
    function askBox(): HTMLElement {
      const input = h("textarea", { rows: 1, placeholder: "Ex. : « bodaise c'est un mariage, et tout le dossier Mr Kobayashy c'est perso »",
        oninput: () => { input.style.height = "auto"; input.style.height = Math.min(120, input.scrollHeight + 2) + "px"; },
        onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(); } } }) as HTMLTextAreaElement;
      const btn = h("button.primary", { onclick: () => void send() }, "Corriger") as HTMLButtonElement;
      const answer = h("div.dk-answer", { hidden: true });
      const say = (...kids: (HTMLElement | string)[]) => { answer.hidden = false; put(answer, ...kids); };
      async function send() {
        const text = input.value.trim();
        if (!text || bg.busy) return;
        if (isTauri && !settings.claudeKey) { toast("Ajoutez votre clé API Anthropic dans Réglages → Claude", "err", 6000); return; }
        merge(await flushEdits());
        // Une recherche ou un filtre est actif : Claude ne touche qu'aux lignes affichées.
        const shown = filtered();
        const part = shown.length < items.length;
        if (part && !shown.length) { toast("Aucune ligne affichée : enlevez le filtre."); return; }
        bg.start("Claude corrige le plan…", { label: "Arrêter", run: () => void diskCancel(root) }); btn.disabled = input.disabled = go.disabled = true; pane.inert = true;
        say(h("div.loading", h("div.spinner"), part ? `Claude regarde les ${fmtN(shown.length)} lignes affichées…` : "Claude regarde votre plan…"),
          h("button.mini", { onclick: () => void diskCancel(root) }, "Arrêter"), " ", h("button.mini", { onclick: () => bg.hide() }, "Continuer en arrière-plan"));
        try {
          const r = await diskInstruct(settings.claudeKey, root, text, part ? shown.map((i) => i.id) : undefined);
          merge(r.items);
          const n = r.items.length;
          say(h("div", h("b", "Claude : "), r.reply || (n ? "C'est corrigé." : "Je n'ai rien trouvé à changer. Pouvez-vous préciser ?")),
            r.missing.length ? h("div.small", { style: "color:var(--red)" }, missingText(r.missing)) : "",
            n ? h("div.small.muted", `${plural(n, "ligne")} changée${n > 1 ? "s" : ""}, affichée${n > 1 ? "s" : ""} ci-dessous. Vérifiez, puis cliquez sur « Ranger ».`) : "");
          if (n) { input.value = ""; input.style.height = "auto"; showOnly(r.items); }
        } catch (e) { say(/arrêtée/.test(String(e)) ? "Demande arrêtée : rien n'a changé." : h("span", { style: "color:var(--red)" }, String(e))); }
        finally { bg.end("Claude a répondu : le plan est à relire."); btn.disabled = input.disabled = false; pane.inert = false; redraw(); }
      }
      return h("div.dk-ask", h("div.dk-ask-row", h("span.dk-ask-t", "✨ Dites à Claude ce qui est mal classé"), input, btn),
        h("div.dk-ask-row.small", h("button.mini", { style: "margin-top:6px", onclick: async () => { if (bg.busy) return; merge(await flushEdits()); void stepAsk(); } }, "Expliquer mes dossiers, avec ses questions…")), answer);
    }
    const merge = (back: DkItem[]) => { for (const u of back) { const i = byId.get(u.id); if (i) Object.assign(i, u); } };
    /** Montre seulement les lignes que Claude vient de changer. */
    let only: Set<string> | null = null;
    function showOnly(list: DkItem[]) {
      only = new Set(list.map((i) => i.id));
      Object.assign(f, { q: "", cat: "", year: "", low: false, placed: false, c1: false, video: false, dups: false, failed: false, mine: false });
      view = "list";
    }

    // --- résumé ---
    function drawSummary() {
      const cats = CATS.map((c) => {
        const list = items.filter((i) => i.category === c && !i.placed);
        const files = list.reduce((s, i) => s + filesOf(i.counts), 0);
        const size = list.reduce((s, i) => s + i.size, 0);
        return h("button.dk-cat" + (f.cat === c ? ".on" : ""), { style: `--tone:${CAT_TONE[c]}`, title: "Afficher seulement ce type", onclick: () => { f.cat = f.cat === c ? "" : c; if (view === "dups" || view === "wait") view = "list"; redraw(); } },
          h("div.dk-cat-h", h("span.dk-cat-i", CAT_ICON[c]), CAT_LABEL[c]),
          h("div.dk-cat-n", fmtN(list.length)), h("div.small.muted", `${fmtN(files)} fichiers · ${size ? fmtSize(size) : "0"}`));
      });
      const placed = items.filter((i) => i.placed).length;
      const stay = items.filter((i) => !i.placed && !moves(i) && !isWaiting(i)).length;
      items.filter(isWaiting).forEach((i) => waitIds.add(i.id)); // type corrigé en mariage par Claude, par exemple
      const w = waiting();
      const years = new Map<string, number>();
      for (const i of items) if (!i.placed) years.set(yearOf(i), (years.get(yearOf(i)) ?? 0) + 1);
      put(summary,
        h("div.dk-cats", ...cats,
          h("div.dk-cat.dk-cat-static", h("div.dk-cat-h", "✓ Déjà rangés"), h("div.dk-cat-n", fmtN(placed)), h("div.small.muted", stay ? `${fmtN(stay)} autre${stay > 1 ? "s" : ""} reste${stay > 1 ? "nt" : ""} en place` : "ne bougent pas"))),
        w && view !== "wait" ? h("div.dk-wait", h("span.dk-wait-i", "♥"), h("div.grow", h("b", "Mariages et événements : je n'y touche pas."),
          h("div.small.muted", `${plural(w, "dossier")} ${w > 1 ? "restent" : "reste"} en place. Dites-moi à quel client ${w > 1 ? "ils sont" : "il est"}, et je ${w > 1 ? "les range" : "le range"}.`)),
          h("button.small", { onclick: () => { view = "wait"; redraw(); } }, "Dire quel client c'est")) : null,
        h("div.dk-years", h("span.small.muted", "Années :"),
          ...[...years.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([y, n]) =>
            h("button.mini.dk-chip" + (f.year === y ? ".on" : ""), { onclick: () => { f.year = f.year === y ? "" : y; if (view === "dups" || view === "wait") view = "list"; redraw(); } }, `${y} · ${fmtN(n)}`))));
    }

    function drawTabs() {
      const t = (k: typeof view, label: string) => h("button" + (view === k ? ".on" : ""), { onclick: () => { view = k; redraw(); } }, label);
      put(tabs, t("tree", "Arborescence après rangement"), t("list", "Liste détaillée"), waitIds.size ? t("wait", `Mariages et événements (${fmtN(waiting())})`) : null, t("dups", `Doublons (${fmtN(plan.dups.length)})`));
    }

    function drawFoot() {
      const sel = items.filter((i) => i.selected && moves(i) && i.status !== "done");
      const files = sel.reduce((s, i) => s + filesOf(i.counts), 0);
      footInfo.textContent = sel.length ? `${plural(sel.length, "groupe")} coché${sel.length > 1 ? "s" : ""} · ${fmtN(files)} fichiers · ${fmtSize(sel.reduce((s, i) => s + i.size, 0) || 1)}` : "Rien de coché";
      go.disabled = !sel.length;
    }

    // --- filtres ---
    function filtered(): DkItem[] {
      const q = f.q.trim().toLowerCase();
      const out = items.filter((i) =>
        (!only || only.has(i.id)) && (!f.mine || (i.by === "vous" && i.status !== "done")) &&
        (!f.cat || i.category === f.cat) && (!f.year || yearOf(i) === f.year) &&
        (!f.low || (isLow(i) && !i.placed)) && (!f.placed || i.placed) && (!f.c1 || i.kind === "captureone" || i.kind === "lightroom") &&
        (!f.video || i.counts.video > 0) && (!f.dups || i.dupes > 0) && (!f.failed || i.status === "failed") &&
        (!q || i.name.toLowerCase().includes(q) || i.from.toLowerCase().includes(q)));
      const cmp: Record<string, (a: DkItem, b: DkItem) => number> = {
        path: (a, b) => a.from.localeCompare(b.from),
        date: (a, b) => (b.date ?? b.dateFrom ?? "").localeCompare(a.date ?? a.dateFrom ?? ""),
        conf: (a, b) => a.confidence - b.confidence,
        size: (a, b) => b.size - a.size,
      };
      return out.sort(cmp[f.sort] ?? cmp.path);
    }

    // --- liste (virtualisée : seules les lignes visibles existent) ---
    const vbox = h("div.dk-vlist");
    const spacer = h("div");
    const layer = h("div.dk-vlayer");
    vbox.append(spacer, layer);
    let rows: DkItem[] = [];
    let raf = 0;
    let drawn = new Map<string, HTMLElement>(); // lignes affichées, par groupe
    vbox.addEventListener("scroll", () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(drawRows); });
    function drawRows() {
      const top = vbox.scrollTop, hgt = vbox.clientHeight || 480;
      const a = Math.max(0, Math.floor(top / ROW_H) - 6), b = Math.min(rows.length, Math.ceil((top + hgt) / ROW_H) + 6);
      layer.style.transform = `translateY(${a * ROW_H}px)`;
      drawn = new Map(rows.slice(a, b).map((i) => [i.id, view === "wait" ? waitRow(i) : row(i)]));
      put(layer, ...drawn.values());
    }
    /** Redessine seulement ces lignes : ce qui est en cours de saisie, même dessus, ne bouge pas. */
    function drawSome(ids: string[]) {
      for (const id of ids) {
        const old = drawn.get(id), i = byId.get(id);
        if (!old || !i) continue;
        const fields = (el: HTMLElement) => [...el.querySelectorAll<HTMLInputElement>("input, select")];
        const at = fields(old).indexOf(document.activeElement as HTMLInputElement), was = fields(old)[at];
        const typed = was?.type === "text" ? { v: was.value, a: was.selectionStart, b: was.selectionEnd } : null;
        const el = view === "wait" ? waitRow(i) : row(i);
        old.replaceWith(el);
        drawn.set(id, el);
        const now = fields(el)[at];
        now?.focus({ preventScroll: true });
        if (typed && now) {
          now.value = typed.v; now.setSelectionRange(typed.a, typed.b);
          // Une valeur remise par le code ne déclenche pas « change » toute seule en quittant le champ.
          now.addEventListener("blur", () => now.dispatchEvent(new Event("change")), { once: true });
        }
      }
    }
    const countEl = h("span.small.muted");

    function queue(e: DkEdit) {
      pendingEdits.set(e.id, { ...pendingEdits.get(e.id), ...e });
      clearTimeout(editTimer);
      editTimer = window.setTimeout(async () => {
        const ids = [...pendingEdits.keys()];
        const back = await flushEdits();
        merge(back);
        if (view === "list" || view === "wait") drawSome([...new Set([...ids, ...back.map((i) => i.id)])]); // même en échec : on peut réessayer
        if (back.length) { if (view === "tree") drawTree(); drawSummary(); drawTabs(); drawFoot(); }
      }, 450);
    }

    function row(i: DkItem): HTMLElement {
      const done = i.status === "done";
      const locked = i.kind === "logiciel";
      const can = moves(i) && !done;
      const cb = h("input", { type: "checkbox", checked: can && i.selected, disabled: !can, title: can ? "Ranger ce groupe" : i.placed ? "Déjà rangé" : done ? "Déjà fait" : "Reste en place",
        onchange: () => { i.selected = cb.checked; queue({ id: i.id, selected: i.selected }); drawFoot(); } }) as HTMLInputElement;
      const dest = done ? h("span", { style: "color:var(--green)" }, "✓ Rangé dans ", h("b", relOf(root, i.to ?? i.toVideo ?? "")))
        : i.placed ? h("span.muted", "✓ Déjà à sa place")
        : isWaiting(i) ? h("span.muted", `Reste en place : corrigez le nom ou le type pour dire quel client c'est`)
        : !moves(i) ? h("span.muted", "Reste en place")
        : h("span", "→ ", h("b", relOf(root, i.to ?? i.toVideo ?? "")), i.to && i.toVideo ? h("span.muted", "  + vidéos dans ", relOf(root, i.toVideo)) : null);
      const badges = [
        i.kind !== "seance" && i.kind !== "projet" ? h("span.dk-badge", KIND_LABEL[i.kind]) : null,
        i.media === "mixte" ? h("span.dk-badge", "Photo + vidéo") : i.media === "video" ? h("span.dk-badge", "Vidéo") : null,
        i.dupes ? h("span.dk-badge.warn", { title: "Même nom et même taille ailleurs sur le disque" }, `${fmtN(i.dupes)} doublon${i.dupes > 1 ? "s" : ""}`) : null,
        i.status === "failed" ? h("span.dk-badge.err", { title: i.message }, "Échec") : null,
      ];
      const name = h("input", { type: "text", value: i.name, disabled: locked, title: "Nom du projet",
        onchange: () => { const v = cleanName(name.value); name.value = v; if (!v || v === i.name) { name.value = i.name; return; } i.name = v; i.by = "vous"; queue({ id: i.id, name: v }); } }) as HTMLInputElement;
      const cat = h("select", { disabled: locked, title: "Type",
        onchange: () => { i.category = cat.value as DkCategory; i.by = "vous"; queue({ id: i.id, category: i.category }); } },
        ...CATS.map((c) => h("option", { value: c, selected: c === i.category }, `${CAT_ICON[c]} ${CAT_ONE[c]}`))) as HTMLSelectElement;
      const date = h("input", { type: "date", value: i.date ?? "", disabled: locked, title: "Date de la séance (année, mois, jour)",
        onchange: () => { if (!date.value) { date.value = i.date ?? ""; return; } i.date = date.value; i.by = "vous"; queue({ id: i.id, date: i.date }); } }) as HTMLInputElement;
      const pct = Math.round(i.confidence * 100);
      const conf = i.placed ? h("span.dk-conf.muted", "·")
        : h("span.dk-conf" + (i.by === "vous" ? ".me" : isLow(i) ? ".low" : ""), { title: (i.by === "vous" ? "Corrigé par vous. " : i.by === "regle" ? "Reconnu automatiquement. " : "Proposé par Claude. ") + i.reason },
          i.by === "vous" ? "vous" : `${pct} %`);
      return h("div.dk-row" + (done ? ".done" : "") + (i.status === "failed" ? ".failed" : ""), { title: `${i.reason}\n${countsText(i.counts)} · ${datesText(i.dateFrom, i.dateTo)}${i.cameras.length ? " · " + i.cameras.join(", ") : ""}` },
        cb,
        h("div.dk-paths",
          h("div.dk-from", h("span.dk-ellip", relOf(root, i.from) || base(root)), ...badges, h("span.dk-meta", `${countsText(i.counts)} · ${fmtSize(i.size || 1)}`)),
          h("div.dk-to.dk-ellip", dest),
          i.status === "failed" ? h("div.small", { style: "color:var(--red)" }, i.message) : null),
        name, cat, date, conf);
    }

    // --- mariages et événements laissés en place : « C'est quel client ? » ---
    /** Saisies pas encore validées : gardées même si la liste est redessinée. */
    const drafts = new Map<string, { name?: string; category?: string; date?: string }>();
    function waitRow(i: DkItem): HTMLElement {
      const done = i.status === "done", told = moves(i);
      const draft = (d: { name?: string; category?: string; date?: string }) => { drafts.set(i.id, { ...drafts.get(i.id), ...d }); };
      const had = drafts.get(i.id);
      const name = h("input", { type: "text", value: had?.name ?? i.name, oninput: () => draft({ name: name.value }), placeholder: "Nom du client", title: "Nom du client (ex. Stella)", disabled: done }) as HTMLInputElement;
      const cat = h("select", { title: "Type", disabled: done, onchange: () => draft({ category: cat.value }) }, ...CATS.filter((c) => c !== "divers").map((c) => h("option", { value: c, selected: c === (had?.category ?? i.category) }, `${CAT_ICON[c]} ${CAT_ONE[c]}`))) as HTMLSelectElement;
      const date = h("input", { type: "date", value: had?.date ?? i.date ?? "", oninput: () => draft({ date: date.value }), title: "Date du shooting", disabled: done }) as HTMLInputElement;
      const say = () => {
        const n = cleanName(name.value);
        if (!n) { toast("Écrivez le nom du client."); return name.focus(); }
        if (!date.value) { toast("Indiquez la date du shooting."); return date.focus(); }
        Object.assign(i, { name: n, category: cat.value, date: date.value, by: "vous", selected: true });
        drafts.delete(i.id);
        queue({ id: i.id, name: n, category: i.category, date: i.date, selected: true });
        btn.disabled = true; btn.textContent = "…";
      };
      for (const el of [name, date]) el.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") say(); });
      const btn = h("button.small" + (told ? "" : ".primary"), { disabled: done, onclick: say }, told ? "Corriger" : "C'est ce client") as HTMLButtonElement;
      return h("div.dk-row.dk-wrow", { title: i.reason },
        h("div.dk-paths",
          h("div.dk-from", h("span.dk-ellip", { title: relOf(root, i.from) }, relOf(root, i.from) || base(root)), h("span.dk-meta", `${countsText(i.counts)} · ${fmtSize(i.size || 1)}`)),
          h("div.dk-to.dk-ellip", done ? h("span", { style: "color:var(--green)" }, "✓ Rangé dans ", h("b", relOf(root, i.to ?? i.toVideo ?? "")))
            : told ? h("span", { title: [i.to, i.toVideo].filter(Boolean).map((p) => relOf(root, p!)).join("\n") }, "→ ", h("b", relOf(root, i.to ?? i.toVideo ?? "")), i.to && i.toVideo ? h("span.muted", " et les vidéos dans ", relOf(root, i.toVideo)) : null)
              : h("span.muted", "Reste en place"))),
        name, cat, date, btn);
    }
    function waitView(): HTMLElement {
      return h("div",
        h("div.card.soft", h("b", "Mariages et événements : je n'y touche pas"), h("p.small.muted", { style: "margin:4px 0 0" },
          "Ces dossiers restent où ils sont, parce que je ne devine pas à quel client ils sont. C'est quel client ? Écrivez son nom, vérifiez le type et la date, puis « C'est ce client ». Je sépare alors les photos et les vidéos, avec le même nom des deux côtés. Vous pouvez aussi le faire plus tard : clic droit sur un dossier, « C'est pour un client… ».")),
        h("div.dk-head.dk-wrow", h("span", "Dossier"), h("span", "C'est quel client ?"), h("span", "Type"), h("span", "Date"), h("span")),
        vbox);
    }

    function listView(): HTMLElement {
      const search = h("input", { type: "search", placeholder: "Chercher un nom, un dossier…", value: f.q, style: "width:220px",
        oninput: () => { f.q = search.value; setRows(); } }) as HTMLInputElement;
      const chip = (k: "low" | "placed" | "c1" | "video" | "dups" | "failed" | "mine", label: string) =>
        h("button.mini.dk-chip" + (f[k] ? ".on" : ""), { onclick: (ev: Event) => { f[k] = !f[k]; (ev.currentTarget as HTMLElement).classList.toggle("on", f[k]); setRows(); } }, label);
      const sort = h("select", { onchange: () => { f.sort = sort.value; setRows(); } },
        ...[["path", "Trier : dossier actuel"], ["date", "Trier : date"], ["conf", "Trier : confiance faible d'abord"], ["size", "Trier : taille"]]
          .map(([v, l]) => h("option", { value: v, selected: f.sort === v }, l))) as HTMLSelectElement;
      const bulk = (label: string, fn: (i: DkItem) => boolean | null) => h("button.mini", { onclick: () => {
        const edits: DkEdit[] = [];
        for (const i of rows) {
          if (!moves(i) || i.status === "done") continue;
          const v = fn(i);
          if (v === null || v === i.selected) continue;
          i.selected = v; edits.push({ id: i.id, selected: v });
        }
        edits.forEach(queue); drawRows(); drawFoot();
        toast(edits.length ? `${plural(edits.length, "groupe")} modifié${edits.length > 1 ? "s" : ""}` : "Rien à changer");
      } }, label);
      // Changer le type de toutes les lignes affichées (après une recherche, par exemple).
      const retype = h("select", { title: "Change le type de toutes les lignes affichées", onchange: async () => {
        const c = retype.value as DkCategory;
        retype.value = "";
        const list = rows.filter((i) => i.kind !== "logiciel" && i.category !== c);
        if (!list.length) { toast("Rien à changer"); return; }
        if (list.length > 1 && !(await confirmBox("Changer le type ?", `${plural(list.length, "ligne")} affichée${list.length > 1 ? "s" : ""} : le type devient « ${CAT_ONE[c]} ». Rien ne bouge avant « Ranger ».`, "Changer le type"))) return;
        for (const i of list) { i.category = c; i.by = "vous"; queue({ id: i.id, category: c }); }
        drawRows();
        toast(`${plural(list.length, "ligne")} changée${list.length > 1 ? "s" : ""}`, "ok");
      } }, h("option", { value: "" }, "Mettre tout en…"), ...CATS.map((c) => h("option", { value: c }, `${CAT_ICON[c]} ${CAT_ONE[c]}`))) as HTMLSelectElement;
      const filtersOn = only || f.cat || f.year;
      return h("div",
        h("div.dk-tools", search, chip("low", "Confiance faible"), chip("placed", "Déjà rangés"), chip("c1", "Capture One / Lightroom"),
          chip("video", "Avec vidéos"), chip("dups", "Doublons"), chip("mine", "Corrigés"), items.some((i) => i.status === "failed") ? chip("failed", "Échecs") : null, sort),
        h("div.dk-tools",
          bulk("Tout cocher", () => true), bulk("Tout décocher", () => false), bulk("Décocher la confiance faible", (i) => (isLow(i) ? false : null)), retype,
          h("span.grow"), filtersOn ? h("button.mini", { onclick: () => { f.cat = ""; f.year = ""; only = null; redraw(); } }, "✕ " + [only && "Changées par Claude", f.cat && CAT_LABEL[f.cat], f.year].filter(Boolean).join(" · ")) : null, countEl),
        h("div.dk-head", h("span"), h("span", "Dossier actuel → nouvelle place"), h("span", "Nom du projet"), h("span", "Type"), h("span", "Date"), h("span", "Sûr ?")),
        vbox);
    }
    function setRows() {
      rows = view === "wait" ? items.filter((i) => waitIds.has(i.id)).sort((a, b) => a.from.localeCompare(b.from)) : filtered();
      spacer.style.height = rows.length * ROW_H + "px";
      countEl.textContent = rows.length === items.length ? plural(items.length, "groupe") : `${fmtN(rows.length)} sur ${plural(items.length, "groupe")}`;
      if (vbox.scrollTop > rows.length * ROW_H) vbox.scrollTop = 0;
      drawRows();
    }

    // --- arborescence future (dépliée à la demande) ---
    interface Node { name: string; kids: Map<string, Node>; units: number; files: number; size: number; item?: DkItem }
    const treeBox = h("div.dk-tree");
    const openPaths = new Set<string>();
    function buildTree(): Node {
      const rootNode: Node = { name: base(root), kids: new Map(), units: 0, files: 0, size: 0 };
      const add = (dest: string, i: DkItem, files: number, size: number) => {
        const parts = relOf(root, dest).split(/[\\/]/).filter(Boolean);
        let n = rootNode;
        n.units++; n.files += files; n.size += size;
        parts.forEach((p, k) => {
          let c = n.kids.get(p);
          if (!c) { c = { name: p, kids: new Map(), units: 0, files: 0, size: 0 }; n.kids.set(p, c); }
          c.units++; c.files += files; c.size += size;
          if (k === parts.length - 1) c.item = i;
          n = c;
        });
      };
      const share = (i: DkItem, video: boolean) => {
        const tot = filesOf(i.counts) || 1;
        const vf = i.counts.video;
        const files = video ? vf : tot - vf;
        return [files, Math.round(i.size * (files / tot))] as const;
      };
      for (const i of filtered()) {
        const dest = i.placed ? i.from : i.status === "done" || i.selected ? i.to ?? null : null;
        const vdest = !i.placed && (i.status === "done" || i.selected) ? i.toVideo : null;
        if (dest && vdest) { add(dest, i, ...share(i, false)); add(vdest, i, ...share(i, true)); }
        else if (dest || vdest) add((dest ?? vdest)!, i, filesOf(i.counts), i.size);
      }
      return rootNode;
    }
    function drawTree() {
      const t = buildTree();
      // Au départ : le 1er niveau ouvert, et le 2e seulement s'il est court (pas « À TRIER » et ses centaines de dossiers).
      if (!openPaths.size) for (const [k, c] of t.kids) { openPaths.add(k); for (const [k2, c2] of c.kids) if (c2.kids.size <= 12) openPaths.add(k + "/" + k2); }
      const nodeEl = (n: Node, path: string, depth: number): HTMLElement => {
        const has = n.kids.size > 0;
        const kids = h("div.dk-kids");
        const fill = () => {
          const list = [...n.kids.values()].sort((a, b) => a.name.localeCompare(b.name, "fr", { numeric: true }));
          const MAX = 300;
          put(kids, ...list.slice(0, MAX).map((c) => nodeEl(c, path + "/" + c.name, depth + 1)),
            list.length > MAX ? h("div.small.muted", { style: `padding-left:${(depth + 1) * 18 + 22}px` }, `… et ${fmtN(list.length - MAX)} autres (utilisez la liste détaillée)`) : null);
        };
        let open = openPaths.has(path);
        const arrow = h("span.dk-arrow", has ? (open ? "▾" : "▸") : "");
        const placedLeaf = n.item?.placed;
        const line = h("div.dk-node" + (n.item ? ".leaf" : ""), { style: `padding-left:${depth * 18}px`, title: n.item ? `Vient de : ${relOf(root, n.item.from) || base(root)}` : "",
          onclick: () => { if (!has) return; open = !open; if (open) { openPaths.add(path); fill(); } else { openPaths.delete(path); put(kids); } arrow.textContent = open ? "▾" : "▸"; } },
          arrow, folderIcon(n.name, "s"), h("span.dk-node-name", n.name),
          n.item && !placedLeaf && n.item.status !== "done" ? h("span.dk-badge.new", "nouveau") : null,
          h("span.dk-node-meta", n.item ? `${fmtN(n.files)} fichiers · ${fmtSize(n.size || 1)}` : `${plural(n.units, "groupe")} · ${fmtN(n.files)} fichiers · ${fmtSize(n.size || 1)}`));
        if (open && has) fill();
        return h("div", line, kids);
      };
      const top = [...t.kids.values()].sort((a, b) => a.name.localeCompare(b.name, "fr"));
      put(treeBox,
        h("div.dk-node.dk-rootnode", folderIcon(base(root), "s"), h("b", drive), h("span.dk-node-meta", `${plural(t.units, "groupe")} · ${fmtN(t.files)} fichiers`)),
        ...(top.length ? top.map((c) => nodeEl(c, c.name, 1)) : [h("p.muted", { style: "padding:10px" }, "Rien de coché pour ce filtre.")]));
    }
    function treeView(): HTMLElement {
      return h("div",
        h("p.small.muted", { style: "margin:0 0 6px" }, "Voici le disque tel qu'il sera après le rangement (seulement les groupes cochés et ceux déjà rangés). « nouveau » = ce qui va arriver. Cliquez sur un dossier pour l'ouvrir."),
        treeBox);
    }

    // --- doublons ---
    function dupsView(): HTMLElement {
      const MAX = 500;
      const list = plan.dups;
      return h("div",
        h("div.card.soft", h("b", "Doublons possibles"), h("p.small.muted", { style: "margin:4px 0 0" },
          "Ces fichiers existent en plusieurs exemplaires (même nom, même taille). Le rangement ne supprime rien. Pour les enlever, utilisez « Supprimer les doublons » : chaque fichier est comparé à son double, puis l'exemplaire en trop part à la corbeille."),
          h("button", { style: "margin-top:8px", disabled: bg.busy, onclick: () => { if (bg.busy) return; m.close(); openDedupe(root); } }, "🧹 Supprimer les doublons…")),
        !list.length ? h("p.muted", "Aucun doublon trouvé.")
          : h("div.dk-dups", ...list.slice(0, MAX).map((d) => h("div.dk-dup",
            h("div", h("b", d.name), h("span.muted.small", `  ${fmtSize(d.size || 1)} · ${d.paths.length} exemplaires`)),
            ...d.paths.map((p) => h("div.small.muted.dk-ellip", "• " + relOf(root, p))))),
            list.length > MAX ? h("p.small.muted", `… et ${fmtN(list.length - MAX)} autres.`) : null));
    }

    function redraw() {
      drawSummary(); drawTabs(); drawFoot();
      if (view === "list") { put(pane, listView()); setRows(); }
      else if (view === "wait") { put(pane, waitView()); setRows(); }
      else if (view === "tree") { put(pane, treeView()); drawTree(); }
      else put(pane, dupsView());
    }
    redraw();

    // ----- 5. Ranger -----
    async function doApply() {
      if (bg.busy) return;
      if (runningJobs > 0) { toast("Une copie ou un import est en cours : attendez la fin avant de ranger le disque.", "err", 7000); return; }
      const back = await flushEdits();
      merge(back);
      const todo = items.filter((i) => i.selected && moves(i) && i.status !== "done");
      if (!todo.length) { toast("Rien de coché"); return; }
      const files = todo.reduce((s, i) => s + filesOf(i.counts), 0);
      const size = todo.reduce((s, i) => s + i.size, 0);
      const toSort = todo.filter((i) => i.category === "divers").length;
      const low = todo.filter((i) => isLow(i) && i.by !== "vous").length;
      if (!(await confirmBox("Ranger le disque maintenant ?",
        `${plural(todo.length, "groupe")} (${fmtN(files)} fichiers, ${fmtSize(size || 1)}) vont être déplacés sur « ${drive} »${toSort ? `, dont ${fmtN(toSort)} dans « À TRIER »` : ""}. ` +
        (waiting() ? `${plural(waiting(), "mariage ou événement", "mariages et événements")} ${waiting() > 1 ? "restent" : "reste"} en place. ` : "") +
        (low ? `${plural(low, "groupe")} ont une confiance faible : vous pouvez encore les décocher. ` : "") +
        "Rien n'est copié, écrasé ni supprimé. Vous pourrez mettre en pause et annuler.", "Ranger maintenant"))) return;
      setStep(5);
      let paused = false;
      const prog = progressBar();
      const note = h("p.small.muted", "Les dossiers changent de place sur le même disque : c'est rapide.");
      put(body, h("div.card.dk-big", h("b", `Rangement de « ${drive} »…`), prog.el, note,
        h("p.small.muted", { style: "margin:8px 0 0" }, "Vous pouvez continuer en arrière-plan : tout reste visible, et vos autres disques marchent normalement. Sur ce disque, rien ne peut être noté, copié ni supprimé avant la fin (ou la pause). Si l'ordinateur s'éteint ou si vous fermez l'application, le rangement reprendra là où il s'est arrêté.")));
      const doPause = () => { paused = true; pause.setAttribute("disabled", ""); pause.textContent = "Pause en cours…"; void diskCancel(root); };
      const pause = h("button", { onclick: doPause }, "Mettre en pause");
      put(m.foot, pause, bg.button());
      bg.start("Rangement en cours… Ce disque est en lecture seule jusqu'à la fin.", { label: "Mettre en pause", run: doPause });
      let allMoves: [string, string][] = [];
      let unused: string[] = [];
      let projects = 0, ok = 0, bad = 0;
      let error = "";
      prog.set(0, todo.length);
      try {
        await runJob(`Rangement du disque ${drive}`, async (job) => {
          const r = await diskApply(root, job, (p) => { prog.set(p.done, p.total || todo.length, p.name ? base(p.name) : undefined); bg.progress(p.done, p.total || todo.length); });
          for (const u of r.items) {
            const i = byId.get(u.id);
            if (i) Object.assign(i, { status: u.status, message: u.message, to: u.to ?? i.to, toVideo: u.toVideo ?? i.toVideo });
          }
          ok = r.done; bad = r.failed; projects = r.projects; paused = paused || r.cancelled;
          allMoves = r.moves; unused = r.unused;
          followMoves(r.moves);
          prog.set(todo.length, todo.length);
          return ok;
        }, undefined, true);
      } catch (e) { error = String(e); }
      const half = paused && ok + bad < todo.length;
      bg.end(error || (half ? `Rangement en pause : ${plural(ok, "groupe")} rangé${ok > 1 ? "s" : ""}.` : `Disque rangé : ${plural(ok, "groupe")}${bad ? `, ${plural(bad, "échec")}` : ""}.`), !!error || bad > 0);
      fsChanged();
      showResult({ todo: todo.length, ok, bad, projects, paused: half, error, unused: unused.filter((d) => !items.some((i) => i.to && isInside(i.to, d))), moved: allMoves.length });
    }

    function showResult(r: { todo: number; ok: number; bad: number; projects: number; paused: boolean; error: string; unused: string[]; moved: number }) {
      setStep(5);
      const failed = items.filter((i) => i.status === "failed");
      const left = items.filter((i) => i.selected && moves(i) && i.status !== "done").length;
      const title = r.error ? "Le rangement s'est arrêté." : r.paused ? "Rangement en pause." : r.bad ? "Rangement terminé, avec quelques échecs." : "✓ Disque rangé !";
      const unusedBox = h("div");
      if (r.unused.length) {
        unusedBox.append(h("div.card",
          h("b", `${plural(r.unused.length, "dossier")} ${r.unused.length > 1 ? "sont" : "est"} maintenant vide${r.unused.length > 1 ? "s" : ""}.`),
          h("p.small.muted", { style: "margin:4px 0 6px" }, "Ils ne contiennent plus aucun fichier. Vous pouvez les mettre à la corbeille (récupérables)."),
          h("div.dk-unused", ...r.unused.slice(0, 200).map((d) => h("div.small.dk-ellip", "📁 ", relOf(root, d)))),
          r.unused.length > 200 ? h("p.small.muted", `… et ${fmtN(r.unused.length - 200)} autres`) : null,
          h("button", { style: "margin-top:8px", onclick: async (ev: Event) => {
            const b = ev.currentTarget as HTMLButtonElement;
            if (!(await confirmBox("Mettre les dossiers vides à la corbeille ?", `${plural(r.unused.length, "dossier")} vide${r.unused.length > 1 ? "s" : ""}. Aucun fichier dedans. Vous pourrez les récupérer dans la corbeille.`, "Mettre à la corbeille"))) return;
            b.disabled = true;
            try { const n = await trashEmpty(r.unused); toast(`${plural(n, "dossier")} vide${n > 1 ? "s" : ""} mis à la corbeille`, "ok"); put(unusedBox); fsChanged(); }
            catch (e) { b.disabled = false; toast(String(e), "err", 8000); }
          } }, "Mettre les dossiers vides à la corbeille…")));
      }
      put(body,
        h("div.card.soft.dk-big", h("b", title),
          h("div.dk-stats", { style: "margin-top:8px" },
            h("div.dk-stat", h("div.dk-stat-n", fmtN(r.ok)), h("div.small", "groupes rangés")),
            r.bad ? h("div.dk-stat", h("div.dk-stat-n", { style: "color:var(--red)" }, fmtN(r.bad)), h("div.small", "échecs")) : null,
            left ? h("div.dk-stat", h("div.dk-stat-n", fmtN(left)), h("div.small", "restent à ranger")) : null,
            r.projects ? h("div.dk-stat", h("div.dk-stat-n", fmtN(r.projects)), h("div.small", "projets ajoutés au suivi"), h("div.small.muted", "sans délai pour les anciens")) : null),
          r.error ? h("p.small", { style: "color:var(--red);margin:8px 0 0" }, r.error) : null,
          !r.paused && !r.error && !left ? h("p.small.muted", { style: "margin:8px 0 0" }, "Les prochains imports sur ce disque iront directement au bon endroit. Pour ce qui sera ajouté à la main, utilisez « Ranger les nouveautés ».") : null),
        failed.length ? h("div.card", h("b", "Ce qui n'a pas pu être rangé"), h("p.small.muted", { style: "margin:2px 0 6px" }, "Ces groupes n'ont pas bougé."),
          ...failed.slice(0, 100).map((i) => h("div.small", h("b", i.name), " : ", relOf(root, i.from), h("div.muted", i.message)))) : null,
        unusedBox);
      const foot: HTMLElement[] = [];
      if (isTauri || r.moved) {
        const undo = h("button", { onclick: () => void undoHere(false) }, "Annuler le rangement");
        foot.push(undo);
      }
      foot.push(h("button", { onclick: () => step3(plan) }, "Revoir le plan"));
      if (left) foot.push(h("button.primary.dk-cta", { onclick: () => void doApply() }, r.paused ? "Reprendre le rangement" : "Réessayer"));
      else foot.push(h("button.primary.dk-cta", { onclick: () => m.close() }, "Terminer"));
      put(m.foot, ...foot);
    }
  }
}


// ---------- démonstration (hors application) ----------

/** Fiche d'un groupe de démonstration : [chemin, type, raw, photos, vidéos, autres, Go, du, au, appareils, catégorie, media, nom, confiance, raison, par, déjà rangé, doublons]. */
type DemoRow = [string, DkKind, number, number, number, number, number, string | null, string | null, string, DkCategory, DkMedia, string, number, string, DkItem["by"], boolean, number];

const DEMO: DemoRow[] = [
  ["DCIM/100NZ6_2", "seance", 412, 0, 0, 0, 18.4, "2026-11-08", "2026-11-08", "Nikon Z 6_2", "client", "photo", "Awa Koné", 0.82, "Dossier d'appareil ; vignettes : portraits en studio, même tenue.", "claude", false, 3],
  ["DCIM/101NZ6_2", "seance", 268, 0, 6, 0, 14.1, "2026-11-22", "2026-11-22", "Nikon Z 6_2", "evenement", "mixte", "Baptême - Famille Yao", 0.71, "Église, robe blanche, nombreux invités.", "claude", false, 0],
  ["Nouveau dossier", "seance", 1840, 0, 24, 0, 92.6, "2026-05-16", "2026-05-17", "Nikon Z 6_2, DJI Mini 4", "mariage", "mixte", "Mariage Kouamé & Ama", 0.91, "Robe de mariée, mairie puis réception ; drone.", "claude", false, 12],
  ["Capture One/Session Yao & Mireille", "captureone", 1210, 340, 0, 2, 61.2, "2026-04-11", "2026-04-11", "Nikon Z 6_2", "mariage", "photo", "Mariage Yao & Mireille", 0.95, "Session Capture One nommée d'après les mariés.", "regle", false, 0],
  ["Capture One/Catalogue Studio 2025.cocatalog", "captureone", 0, 0, 0, 1, 3.4, "2025-01-03", "2025-12-30", "", "divers", "photo", "Catalogue Studio 2025", 0.5, "Catalogue Capture One : bouge en entier ; type incertain.", "regle", false, 0],
  ["Lightroom/Catalogue 2024", "lightroom", 0, 0, 0, 3, 2.1, "2024-02-01", "2024-12-20", "", "divers", "photo", "Catalogue Lightroom 2024", 0.45, "Catalogue Lightroom et ses aperçus : bougent ensemble.", "regle", false, 0],
  ["PHOTOS/CLIENTS/2026/Mars/Fatou - 12 mars", "projet", 240, 60, 0, 1, 11.8, "2026-03-12", "2026-03-12", "Nikon Z 6_2", "client", "photo", "Fatou", 1, "Déjà à sa place (projet suivi).", "regle", true, 0],
  ["PHOTOS/MARIAGES/2026/Mariage Diallo", "projet", 1530, 410, 0, 0, 74.5, "2026-02-21", "2026-02-21", "Nikon Z 6_2", "mariage", "photo", "Mariage Diallo", 1, "Déjà à sa place (projet suivi).", "regle", true, 0],
  ["PHOTOS/PERSO/2026/Juin/Awa - 03 juin", "projet", 180, 20, 0, 0, 8.2, "2026-06-03", "2026-06-03", "Nikon Z 6_2", "perso", "photo", "Awa", 1, "Déjà à sa place.", "regle", true, 0],
  ["VIDEOS/CLIENTS/2026/Juillet/Clip - Didi B - 02 juillet", "projet", 0, 0, 86, 4, 212.0, "2026-07-02", "2026-07-03", "Sony FX3", "client", "video", "Clip - Didi B", 1, "Déjà à sa place.", "regle", true, 0],
  ["Bureau/photos anniv fatou", "seance", 0, 320, 0, 0, 2.9, "2025-12-20", "2025-12-20", "iPhone 15 Pro", "evenement", "photo", "Anniversaire 30 ans Fatou", 0.88, "Nom du dossier : « anniv fatou » ; gâteau, ballons « 30 ».", "claude", false, 0],
  ["Séance du 2026-02-14", "vrac", 0, 46, 0, 0, 0.4, "2026-02-14", "2026-02-14", "iPhone 15 Pro", "perso", "photo", "Séance du 14 février 2026", 0.42, "Photos en vrac à la racine, sans indice clair.", "claude", false, 46],
  ["Séance du 2025-08-30", "vrac", 88, 0, 0, 0, 3.8, "2025-08-30", "2025-08-30", "Nikon D750", "client", "photo", "Entreprise Sotra", 0.55, "Portraits en costume, fond gris : sans doute une entreprise.", "claude", false, 0],
  ["RUSH/Mariage Bamba drone", "seance", 0, 0, 38, 0, 96.0, "2025-11-29", "2025-11-29", "DJI Mavic 3", "mariage", "video", "Mariage Bamba", 0.86, "« Mariage Bamba » dans le nom ; vidéos de drone.", "regle", false, 0],
  ["RUSH/clip didi b bonus", "seance", 0, 0, 12, 0, 31.0, "2026-07-03", "2026-07-03", "Sony FX3", "client", "video", "Clip - Didi B", 0.77, "Même date et même caméra que le clip déjà rangé.", "claude", false, 4],
  ["Documents/Contrats 2026", "divers", 0, 0, 0, 34, 0.02, null, null, "", "divers", "photo", "Contrats 2026", 0.9, "Pas de photo ni de vidéo : reste en place.", "regle", false, 0],
  ["Musique", "divers", 0, 0, 0, 120, 0.9, null, null, "", "divers", "photo", "Musique", 0.9, "Fichiers audio : restent en place.", "regle", false, 0],
  ["Sauvegarde iPhone/2024", "seance", 0, 1460, 210, 0, 21.0, "2024-01-02", "2024-12-28", "iPhone 13", "divers", "mixte", "Sauvegarde iPhone 2024", 0.35, "Photos personnelles de toute l'année, mélangées.", "claude", false, 230],
  ["Export/Instagram", "seance", 0, 64, 0, 0, 0.2, "2026-09-10", "2026-09-18", "", "retouche", "photo", "Exports Instagram", 0.88, "Dossier « Export » : photos finies, à part des photos brutes.", "regle", false, 64],
  ["Kader/shooting mode", "seance", 330, 0, 0, 0, 15.2, "2026-10-04", "2026-10-04", "Nikon Z 6_2", "perso", "photo", "Shooting mode - Kader", 0.8, "Shooting perso, mannequins, collection mode.", "claude", false, 0],
  ["WEDDING/Kone & Sarah", "seance", 2100, 0, 0, 0, 98.1, "2025-06-14", "2025-06-14", "Nikon Z 6_2", "mariage", "photo", "Mariage Koné & Sarah", 0.97, "Dossier « WEDDING » au nom des mariés.", "regle", false, 0],
  ["WEDDING/Kone & Sarah copie", "seance", 2100, 0, 0, 0, 98.1, "2025-06-14", "2025-06-14", "Nikon Z 6_2", "mariage", "photo", "Mariage Koné & Sarah (copie)", 0.62, "Copie complète du dossier précédent : doublons signalés.", "claude", false, 2100],
  ["CLIENT/Hotel Ivoire", "seance", 140, 30, 0, 2, 7.6, "2026-01-20", "2026-01-21", "Nikon Z 6_2", "client", "photo", "Hôtel Ivoire", 0.93, "Photos d'architecture et d'intérieur, nom du client.", "regle", false, 0],
  ["CLIENT/Orange CI corporate", "seance", 220, 0, 0, 0, 10.1, "2026-08-12", "2026-08-12", "Nikon Z 6_2", "client", "photo", "Orange CI corporate", 0.9, "Portraits corporate, nom du client.", "regle", false, 0],
  ["CLIENT/sans nom 3", "seance", 96, 0, 0, 0, 4.4, null, null, "Nikon D750", "client", "photo", "Shooting du 2024-03", 0.3, "Pas de date lisible ; date des fichiers incertaine.", "claude", false, 0],
  ["EVENEMENTS/Gala Rotary", "seance", 640, 0, 14, 0, 33.0, "2025-10-18", "2025-10-18", "Nikon Z 6_2, Sony FX3", "evenement", "mixte", "Gala Rotary Abidjan", 0.92, "Gala, discours, remise de prix.", "claude", false, 0],
  ["EVENEMENTS/Concert", "seance", 410, 0, 22, 0, 52.0, "2026-04-25", "2026-04-26", "Nikon Z 6_2, Sony FX3", "evenement", "mixte", "Concert - Palais de la Culture", 0.74, "Scène, public, éclairages.", "claude", false, 0],
  ["PROJET PERSO/Awa studio noir", "seance", 120, 10, 0, 0, 5.6, "2026-05-02", "2026-05-02", "Nikon Z 6_2", "perso", "photo", "Awa (fond noir)", 0.85, "Projet perso, modèle Awa, fond noir.", "regle", false, 0],
  ["PROJET PERSO/test flash", "seance", 24, 0, 0, 0, 1.1, "2026-03-02", "2026-03-02", "Nikon Z 6_2", "perso", "photo", "Test flash studio", 0.66, "Quelques essais d'éclairage.", "claude", false, 0],
  ["PHOTO RETOUCHE/Mariage Kouamé retouches", "seance", 0, 180, 0, 6, 9.4, "2026-05-16", "2026-05-17", "Nikon Z 6_2", "retouche", "photo", "Mariage Kouamé & Ama", 0.95, "Dossier « PHOTO RETOUCHE » : photos retouchées, à part des photos brutes.", "regle", false, 0],
  ["LIVRAISON CLIENTS/Awa Koné", "seance", 0, 60, 0, 0, 0.8, "2026-11-08", "2026-11-08", "Nikon Z 6_2", "retouche", "photo", "Awa Koné", 0.95, "Dossier « LIVRAISON CLIENTS » : photos livrées, à part des photos brutes.", "regle", false, 60],
  ["VIDEO/Teaser mariage Bamba", "seance", 0, 0, 3, 1, 4.2, "2025-12-05", "2025-12-05", "", "retouche", "video", "Mariage Bamba", 0.81, "Montage final du teaser : vidéo exportée.", "claude", false, 0],
  ["Séance du 2026-12-12", "vrac", 52, 0, 0, 0, 2.3, "2026-12-12", "2026-12-12", "Nikon Z 6_2", "client", "photo", "Séance du 12 décembre 2026", 0.38, "RAW en vrac, sans indice.", "claude", false, 0],
  ["Séance du 2026-12-18", "vrac", 0, 0, 9, 0, 18.0, "2026-12-18", "2026-12-18", "Sony FX3", "client", "video", "Séance vidéo du 18 décembre 2026", 0.44, "Rushes vidéo en vrac.", "claude", false, 0],
  ["7 jours/Fête Tabaski", "seance", 0, 210, 18, 0, 6.8, "2026-05-27", "2026-05-27", "iPhone 15 Pro", "perso", "mixte", "Tabaski 2026 en famille", 0.79, "Photos de famille, fête.", "claude", false, 0],
  ["SEDJRAU/Defile", "seance", 560, 0, 0, 0, 25.9, "2026-09-27", "2026-09-27", "Nikon Z 6_2", "evenement", "photo", "Défilé de mode - Sedjrau", 0.83, "Podium, mannequins ; nom du dossier.", "claude", false, 0],
  ["DCIM/102NZ6_2", "seance", 96, 0, 0, 0, 4.3, "2026-12-02", "2026-12-02", "Nikon Z 6_2", "client", "photo", "Famille Traoré", 0.61, "Portrait de famille en extérieur.", "claude", false, 0],
  ["Ancien Mac/Images", "seance", 0, 880, 40, 12, 7.9, "2019-03-01", "2022-08-14", "Canon EOS 600D", "divers", "mixte", "Ancien Mac - Images", 0.25, "Photos de plusieurs années mélangées : à trier à la main.", "claude", false, 120],
  ["Clients 2023/Mariage Konan", "seance", 1720, 0, 0, 0, 79.0, "2023-08-19", "2023-08-19", "Nikon D750", "mariage", "photo", "Mariage Konan", 0.94, "Nom du dossier et robe de mariée.", "regle", false, 0],
  ["Clients 2023/Bapteme Grace", "seance", 300, 0, 0, 0, 13.0, "2023-09-09", "2023-09-09", "Nikon D750", "evenement", "photo", "Baptême - Grâce", 0.87, "Nom du dossier.", "regle", false, 0],
];

const DEFAULT_FOLDERS: Record<Exclude<DkCategory, "divers" | "retouche">, string> = { client: "CLIENTS", mariage: "MARIAGES", perso: "PERSO", evenement: "EVENEMENTS" };

/** Destination calculée comme le moteur (drives::shoot_parent + project_folder), avec la règle par défaut (Année › Mois › Client - date).
 *  Mariages et événements : en place tant que le photographe n'a pas dit quel client c'est. */
function demoTarget(root: string, i: Pick<DkItem, "from" | "category" | "media" | "date" | "name" | "placed" | "kind" | "counts" | "by">): [string | null, string | null] {
  if (i.placed) return [null, null];
  if (i.kind === "divers") return [null, null];
  const media = filesOf(i.counts) === i.counts.other ? null : i.media;
  if (!media) return [null, null];
  if (i.category === "divers" || !i.date) return [`${root}/À TRIER/${relOf(root, i.from)}`, null];
  if ((i.category === "mariage" || i.category === "evenement") && i.by !== "vous") return [null, null];
  const n = cleanName(i.name) || "Sans nom";
  if (i.category === "retouche") {
    const out = (video: boolean) => [root, ...exportFolderPath(i.date!, n, undefined, video)].join("/");
    return media === "video" ? [null, out(true)] : [out(false), media === "mixte" ? out(true) : null];
  }
  const w = shootFolderPath(i.date, n, undefined, i.category).join("/");
  const at = (video: boolean) => `${root}/${video ? "VIDEOS" : "PHOTOS"}/${DEFAULT_FOLDERS[i.category as Exclude<DkCategory, "divers" | "retouche">]}/${w}`;
  if (media === "video") return [null, at(true)];
  if (media === "mixte" && i.kind !== "captureone" && i.kind !== "lightroom") return [at(false), at(true)];
  return [at(false), null];
}

/** Jeu de démonstration réaliste (~40 groupes). `extra` ajoute des groupes générés (essais de rapidité : 5000+). */
export function diskorgMock(root = "/Volumes/Baladeur 1", extra = 0): { inventory: DkInventory; plan: DkPlan; estimate: DkEstimate } {
  const units: DkUnit[] = [];
  const items: DkItem[] = [];
  const rows: DemoRow[] = [...DEMO];
  const first = ["Awa", "Fatou", "Kader", "Mariam", "Yao", "Aya", "Ibrahim", "Grâce", "Koffi", "Salimata", "Junior", "Nadia"];
  const cats: DkCategory[] = CATS.filter((c) => c !== "retouche");
  for (let k = 0; k < extra; k++) {
    const c = cats[k % 5], y = 2018 + (k % 9), mo = 1 + (k % 12), d = 1 + (k % 28);
    const date = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const who = first[k % first.length];
    const name = c === "mariage" ? `Mariage ${who} & ${first[(k + 3) % first.length]}` : c === "perso" ? `${who}` : c === "evenement" ? `Anniversaire ${who}` : c === "client" ? `${who}` : `Séance du ${date}`;
    rows.push([`Archives ${y}/Dossier ${k}`, k % 7 === 0 ? "vrac" : "seance", 50 + (k % 400), k % 3 ? 0 : 20, k % 11 ? 0 : 5, 0, 1 + (k % 40), date, date, "Nikon D750",
      c, k % 11 ? "photo" : "mixte", name, ((k * 37) % 100) / 100, "Généré pour l'essai.", "claude", k % 13 === 0, k % 17 === 0 ? 2 : 0]);
  }
  const dups: DkDup[] = [];
  rows.forEach((r, n) => {
    const [rel, kind, raw, image, video, other, gb, from, to, cams, category, media, name, conf, reason, by, placed, dupes] = r;
    const id = "u" + (n + 1);
    const path = `${root}/${rel}`;
    const counts = { raw, image, video, other };
    const size = Math.round(gb * 1e9);
    units.push({ id, path, kind, counts, size, dateFrom: from, dateTo: to, cameras: cams ? cams.split(", ") : [], samples: raw ? ["DSC_0001.NEF", "DSC_0002.NEF"] : image ? ["IMG_0001.JPG"] : [], rated: n % 4 ? 0 : 12, clues: rel.split("/").slice(0, -1), dupes, placed });
    const it: DkItem = { id, from: path, kind, counts, size, dateFrom: from, dateTo: to, cameras: cams ? cams.split(", ") : [], dupes, placed, category, media, date: from,
      name, confidence: conf, reason, by, to: null, toVideo: null, selected: false, status: "todo", message: "" };
    [it.to, it.toVideo] = demoTarget(root, it);
    it.selected = moves(it);
    items.push(it);
    if (dupes && n < DEMO.length) dups.push({ name: raw ? "DSC_0412.NEF" : "IMG_2210.JPG", size: raw ? 45e6 : 3.2e6, paths: [`${path}/${raw ? "DSC_0412.NEF" : "IMG_2210.JPG"}`, `${root}/Sauvegarde iPhone/2024/${raw ? "DSC_0412.NEF" : "IMG_2210.JPG"}`] });
  });
  dups.push({ name: "DSC_1001.NEF … (2 100 fichiers)", size: 98.1e9, paths: [`${root}/WEDDING/Kone & Sarah`, `${root}/WEDDING/Kone & Sarah copie`] });
  const files = units.reduce((s, u) => s + filesOf(u.counts), 0);
  const forClaude = items.filter((i) => i.by === "claude").length;
  const calls = Math.max(1, Math.ceil(forClaude / 100));
  const thumbs = items.filter((i) => i.by === "claude" && i.confidence < LOW).length * 3;
  const now = Date.now();
  return {
    inventory: { root, drive: driveName(root), scannedAt: now, units, files, size: units.reduce((s, u) => s + u.size, 0), dirs: units.length * 6, skipped: 4, incremental: false },
    plan: { root, drive: driveName(root), created: now, updated: now, items, dups, incremental: false, harmonized: false },
    estimate: { units: units.length, byRules: units.length - forClaude, forClaude, calls, thumbs,
      inputTokens: calls * 2500 + forClaude * 420 + thumbs * 1100, outputTokens: forClaude * 110 },
  };
}

/** Jeu de démonstration à brancher dans mock.ts (Baladeur 1). */
export const DISKORG_MOCK = diskorgMock();

// État de la démo (navigateur seul).
const mock = { cancel: false, data: new Map<string, ReturnType<typeof diskorgMock>>(), plans: new Map<string, DkPlan>(), harmonized: new Map<string, number>(), journal: new Map<string, [string, string][]>(), about: "", answers: new Map<string, DkAnswer[]>() };
/** Dans la démo, un disque dont le nom contient « Archive » ou « Kobayashi » a 6000 groupes (essai de rapidité). */
const demoSize = (root: string) => (/archive|kobayashi/i.test(root) ? 6000 : 0);

async function fakeLoop(root: string, phase: DkPhase, total: number, ms: number, onProg?: (p: DkProgress) => void, name?: (i: number) => string) {
  mock.cancel = false;
  const step = Math.max(1, Math.round(total / 25));
  for (let i = 0; i <= total; i += step) {
    if (mock.cancel) { mock.cancel = false; throw new Error("Analyse annulée"); }
    await new Promise((r) => setTimeout(r, ms / 25));
    onProg?.({ root, phase, done: Math.min(i, total), total, name: name?.(i) });
  }
}
async function mockScan(root: string, incremental: boolean, onProg?: (p: DkProgress) => void): Promise<DkInventory> {
  const d = diskorgMock(root, demoSize(root));
  await fakeLoop(root, "scan", d.inventory.dirs, 1800, onProg, (i) => `${root}/${DEMO[i % DEMO.length][0]}`);
  if (incremental) {
    // Les nouveautés : ce qui est arrivé en décembre 2026 hors de l'arborescence.
    const keep = new Set(d.inventory.units.filter((u) => !u.placed && (u.dateFrom ?? "") >= "2026-12-01").map((u) => u.id));
    d.inventory.units = d.inventory.units.filter((u) => keep.has(u.id));
    d.plan.items = d.plan.items.filter((i) => keep.has(i.id));
    d.plan.incremental = d.inventory.incremental = true;
    d.estimate = { ...d.estimate, units: keep.size, byRules: 0, forClaude: keep.size, calls: 1, thumbs: 3, inputTokens: 2500 + keep.size * 420 + 3300, outputTokens: keep.size * 110 };
  }
  mock.data.set(root, d);
  return d.inventory;
}
function mockEstimate(root: string): DkEstimate {
  const d = mock.data.get(root);
  if (!d) throw new Error("Analysez d'abord le disque");
  return d.estimate;
}
async function mockClassify(root: string, onProg?: (p: DkProgress) => void): Promise<DkClassifyReport> {
  const d = mock.data.get(root);
  if (!d) throw new Error("Analysez d'abord le disque");
  await fakeLoop(root, "classify", d.estimate.calls, 1500 + d.estimate.calls * 200, onProg);
  mock.plans.set(root, structuredClone(d.plan));
  return { byRules: d.estimate.byRules, byClaude: d.estimate.forClaude, failed: 0, usd: usdOf(d.estimate) };
}
function mockUpdate(root: string, edits: DkEdit[]): DkItem[] {
  const p = mock.plans.get(root);
  if (!p) throw new Error("Pas de plan");
  const by = new Map(p.items.map((i) => [i.id, i]));
  const out: DkItem[] = [];
  for (const e of edits) {
    const i = by.get(e.id);
    if (!i) continue;
    if (i.status === "done" || i.placed) {
      if (e.name === undefined && e.category === undefined && e.date === undefined) continue;
      if (i.status === "done") i.from = i.to ?? i.toVideo ?? i.from;
      Object.assign(i, { status: "todo", placed: false, selected: true });
    }
    if (e.name !== undefined) i.name = cleanName(e.name) || i.name;
    if (e.category !== undefined) i.category = e.category;
    if (e.date !== undefined) i.date = e.date;
    if (e.selected !== undefined) i.selected = e.selected;
    if (e.name !== undefined || e.category !== undefined || e.date !== undefined) { i.by = "vous"; i.confidence = 1; [i.to, i.toVideo] = demoTarget(root, i); }
    out.push(structuredClone(i));
  }
  p.updated = Date.now();
  return out;
}
/** Faux Claude : le type cité dans la phrase, pour les lignes dont le nom ou le dossier contient un mot de la phrase. */
function mockInstruct(root: string, text: string, ids?: string[]): DkInstructReport {
  const flat = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const words = flat(text).split(/[^a-z0-9]+/).filter(Boolean);
  const cat = CATS.find((c) => words.some((w) => w.startsWith(flat(c).slice(0, 5))));
  const who = words.filter((w) => w.length > 3 && !CATS.some((c) => w.startsWith(flat(c).slice(0, 5))) && !["tout", "dossier", "plutot", "sont", "cest"].includes(w));
  const hit = (mock.plans.get(root)?.items ?? []).filter((i) => (!ids || ids.includes(i.id)) && i.category !== cat && who.some((w) => flat(i.name + " " + relOf(root, i.from)).includes(w)));
  if (!cat || !hit.length) return { reply: "Je n'ai pas trouvé de quel dossier vous parlez. Pouvez-vous donner son nom ?", items: [], missing: [] };
  return { reply: `J'ai mis ${plural(hit.length, "dossier")} en « ${CAT_ONE[cat]} ».`, items: mockUpdate(root, hit.map((i) => ({ id: i.id, category: cat }))), missing: [] };
}
/** Fausses questions : une seule série, puis tout est clair. */
function mockInterview(root: string): DkInterview {
  const asked = (mock.answers.get(root) ?? []).some((a) => a.folder);
  if (asked) mock.about = "Photographe et vidéaste à Abidjan : clients, mariages et projets personnels avec des modèles.";
  return { about: mock.about, questions: asked ? [] : [
    { folder: "MR KOBAYASHY 2026/PROJET PERSO", question: "Que mettez-vous dans ce dossier ?", options: ["Mes projets à moi", "Des clients", "Les deux"] },
    { folder: "MR KOBAYASHY 2026/SEDJRAU", question: "SEDJRAU, c'est qui ?", options: ["Un client", "Une marque", "Un modèle"] },
    { folder: "", question: "Quels shootings faites-vous le plus souvent ?", options: ["Portraits", "Mariages", "Événements"] },
  ] };
}
function mockAnswer(root: string, answers: DkAnswer[], about?: string): number {
  if (about !== undefined) mock.about = about;
  if (!answers.length) return 0;
  const key = (a: DkAnswer) => a.folder + "|" + a.question;
  mock.answers.set(root, [...(mock.answers.get(root) ?? []).filter((x) => !answers.some((a) => key(a) === key(x))), ...answers].filter((a) => a.answer.trim()));
  mock.plans.delete(root);
  return mock.data.get(root)?.estimate.forClaude ?? 0;
}
async function mockApply(root: string, _job: string, onProg?: (p: DkProgress) => void): Promise<DkApplyReport> {
  const p = mock.plans.get(root);
  if (!p) throw new Error("Pas de plan");
  const by = new Map(p.items.map((i) => [i.id, i]));
  const ids = p.items.filter((i) => i.selected && moves(i) && i.status !== "done").map((i) => i.id);
  const out: DkApplyReport = { items: [], moves: [], projects: 0, unused: [], done: 0, failed: 0, cancelled: false };
  mock.cancel = false;
  const journal = mock.journal.get(root) ?? [];
  let n = 0;
  for (const id of ids) {
    const i = by.get(id);
    if (!i) continue;
    if (mock.cancel) { mock.cancel = false; out.cancelled = true; break; }
    if (++n % 8 === 0) { await new Promise((r) => setTimeout(r, 40)); onProg?.({ root, phase: "apply", done: n, total: ids.length, name: i.from }); }
    // Un échec de démonstration : un dossier ouvert ailleurs.
    if (i.from.endsWith("Export/Instagram")) { i.status = "failed"; i.message = "Dossier utilisé par une autre application (Lightroom ouvert ?)."; }
    else {
      i.status = "done"; i.message = "";
      if (i.to) { out.moves.push([i.from, i.to]); journal.push([i.from, i.to]); }
      else if (i.toVideo) { out.moves.push([i.from, i.toVideo]); journal.push([i.from, i.toVideo]); }
      if (i.category !== "divers" && i.category !== "retouche") out.projects += i.to && i.toVideo ? 2 : 1;
      const parent = i.from.slice(0, i.from.lastIndexOf("/"));
      if (parent !== root) out.unused.push(parent);
    }
    if (i.status === "done") out.done++; else out.failed++;
    out.items.push({ id, status: i.status, message: i.message, to: i.to, toVideo: i.toVideo });
  }
  mock.journal.set(root, journal);
  if (p.items.every((i) => !i.selected || !moves(i) || i.status === "done")) { p.harmonized = true; mock.harmonized.set(root, Date.now()); }
  out.unused = [...new Set(out.unused)].filter((d) => !p.items.some((i) => i.status !== "done" && isInside(i.from, d)));
  return out;
}
async function mockUndo(root: string): Promise<DkUndoReport> {
  await new Promise((r) => setTimeout(r, 600));
  const p = mock.plans.get(root);
  const j = mock.journal.get(root) ?? [];
  p?.items.forEach((i) => { if (i.status === "done" || i.status === "failed") { i.status = "todo"; i.message = ""; } });
  mock.journal.delete(root);
  return { restored: j.length, failed: [], moves: j.map(([a, b]) => [b, a] as [string, string]).reverse() };
}
function mockPending(): DkPending[] {
  return [...mock.plans.values()].flatMap((p) => {
    const todo = p.items.filter((i) => i.selected && moves(i) && i.status !== "done").length;
    const done = p.items.filter((i) => i.status === "done").length;
    return done && todo ? [{ root: p.root, drive: p.drive, todo, done, failed: p.items.filter((i) => i.status === "failed").length, updated: p.updated }] : [];
  });
}

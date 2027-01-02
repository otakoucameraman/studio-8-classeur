// « Trier avec l'IA » : tri d'une série de n'importe quelle taille.
// 1) Analyse gratuite sur l'ordinateur (sans internet ni clé) : netteté, exposition, rafales/doublons.
// 2) Claude (facultatif) regarde les photos par lots de 40, 4 lots à la fois, sans limite de nombre.
//    Mode « Mixte » (par défaut) : 1re passe Claude Haiku sur toutes les photos pour écarter le raté évident,
//    2e passe Claude Opus seulement sur les photos gardées pour choisir les meilleures ; la note finale vient
//    d'Opus pour les photos qu'il a vues, de Haiku pour les autres (fusion côté Rust : ai_merge_mixed).
// Rien n'est appliqué sans votre clic : vous cochez, puis « Appliquer les notes cochées ».
import { fileUrl, isTauri, listen } from "./api";
import { confirmBox, h, modal, toast, plural, settings, stars } from "./ui";

// ---------- types ----------

export interface ReviewPhoto { path: string; name: string; mtime: number; rating: number; kind: string }
export interface ReviewOpts {
  onApplied(): void;
  applyRatings(changes: { path: string; rating: number }[]): Promise<void>;
  /** false = pas d'annulation par Ctrl+Z à cet endroit (on ne l'annonce pas). */
  undoable?: boolean;
}
/** Résultat de l'analyse locale (commande Rust « quality_analyze »), une entrée par photo. */
export interface QualityPhoto {
  path: string;
  /** Netteté 0-100, relative à la série. */
  sharpness: number;
  flou: boolean; surexposee: boolean; sousexposee: boolean;
  /** Chemin de la meilleure photo du groupe quand celle-ci en est un doublon / une rafale. */
  doublonDe: string | null;
  meilleureDuGroupe: boolean;
  groupId: number | null;
  erreur?: string | null;
}
export interface QualityProgress { job: string; done: number; total: number; name?: string }
export interface BatchPhoto { index: number; rating: number; issues: string[]; note: string }
/** Réponse de « ai_review_batch » pour un lot. refused = Claude a refusé : lot « non analysé ». */
export interface BatchReview { photos: BatchPhoto[]; summary: string; refused?: boolean; message?: string | null }
export type ReviewModel = "claude-haiku-5-5" | "claude-opus-5-5";
/** Choix proposé dans la fenêtre : un seul modèle, ou les deux en mode mixte. */
export type ReviewChoice = "mixte" | ReviewModel;
/** Passe envoyée au moteur : « tri » = 1re passe Haiku du mode mixte, « choix » = 2e passe Opus. */
export type ReviewPass = "tri" | "choix";
/** Avis d'une passe sur une photo (commande « ai_merge_mixed »). */
export interface PathReview { path: string; rating: number; issues: string[]; note: string }
export interface MixedReview extends PathReview { source: "opus" | "haiku"; opusMissing: boolean }

export const BATCH_SIZE = 40;
export const PARALLEL = 4;
const PAGE = 120;

export const MODELS: Record<ReviewModel, { label: string; inPrice: number; outPrice: number }> = {
  "claude-haiku-5-5": { label: "Économique (Claude Haiku 5.5)", inPrice: 0.10, outPrice: 0.50 },
  "claude-opus-5-5": { label: "Précis (Claude Opus 5.5)", inPrice: 4, outPrice: 20 },
};
export const CHOICES: Record<ReviewChoice, string> = {
  mixte: "Mixte : Haiku écarte le raté, Opus choisit les meilleures (recommandé)",
  "claude-opus-5-5": MODELS["claude-opus-5-5"].label,
  "claude-haiku-5-5": MODELS["claude-haiku-5-5"].label,
};
const HAIKU: ReviewModel = "claude-haiku-5-5";
const OPUS: ReviewModel = "claude-opus-5-5";
/** Même règle que MIXED_KEEP_MIN (ai.rs) : Haiku garde pour Opus toute photo notée 0 ou plus (-1 = raté évident). */
export const keptForOpus = (rating: number) => rating >= 0;
/** Choix mémorisé (localStorage « review-model ») : l'ancienne valeur est respectée, sinon mixte. */
export function savedChoice(): ReviewChoice {
  const v = localStorage.getItem("review-model");
  return v && v in CHOICES ? (v as ReviewChoice) : "mixte";
}

/** Coût estimé en dollars : vignette 512 px ≈ 230 jetons + ~30 jetons de contexte par photo,
 *  ~700 jetons de consigne par lot ; ~40 jetons de réponse par photo + ~150 par lot. */
export function estimateCost(n: number, model: ReviewModel): { usd: number; inTok: number; outTok: number } {
  const batches = Math.ceil(n / BATCH_SIZE);
  const inTok = n * 260 + batches * 700, outTok = n * 40 + batches * 150;
  const m = MODELS[model];
  return { usd: (inTok * m.inPrice + outTok * m.outPrice) / 1e6, inTok, outTok };
}
export const fmtUsd = (usd: number) =>
  usd <= 0 ? "0 $" : usd < 0.01 ? "moins de 0,01 $" : usd.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " $";

// ---------- appels à l'application (avec démo hors application) ----------

async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mockCancelled = new Set<string>();

/** Analyse locale de toutes les photos ; la progression arrive par « quality-progress ». */
export async function qualityAnalyze(paths: string[], job: string, onProgress: (p: QualityProgress) => void): Promise<QualityPhoto[]> {
  if (!isTauri) {
    for (let i = 0; i < paths.length; i += 100) {
      if (mockCancelled.has(job)) throw new Error("Analyse annulée");
      await sleep(Math.max(15, 1500 / Math.ceil(paths.length / 100)));
      onProgress({ job, done: Math.min(paths.length, i + 100), total: paths.length, name: base(paths[Math.min(paths.length - 1, i + 99)]) });
    }
    return REVIEW_MOCK.quality(paths);
  }
  const un = await listen<QualityProgress>("quality-progress", (p) => { if (p.job === job) onProgress(p); });
  try { return normalizeQuality(await invoke<unknown>("quality_analyze", { paths, job })); } finally { un(); }
}
export function qualityCancel(job: string): Promise<void> {
  if (!isTauri) { mockCancelled.add(job); return Promise.resolve(); }
  return invoke<void>("quality_cancel", { job });
}
/** Un lot (≤ 40 photos) envoyé à Claude ; context[i] = remarques locales de paths[i]. */
export function aiReviewBatch(key: string, model: ReviewModel, paths: string[], brief: string, context: string[], pass?: ReviewPass): Promise<BatchReview> {
  if (!isTauri) return sleep(500 + Math.random() * 500).then(() => REVIEW_MOCK.batch(paths, pass));
  // Côté Rust l'argument s'appelle local_flags (localFlags en JS) ; pas de résumé par lot.
  return invoke<BatchReview>("ai_review_batch", { key, model, paths, brief, localFlags: context, pass: pass ?? null }).then((r) => ({ ...r, summary: r.summary ?? r.message ?? "" }));
}
/** Fusion des deux passes du mode mixte (règle unique côté Rust ; copie ici pour la démo hors application). */
export function aiMergeMixed(haiku: PathReview[], opus: PathReview[]): Promise<MixedReview[]> {
  if (isTauri) return invoke<MixedReview[]>("ai_merge_mixed", { haiku, opus });
  const clamp = (n: number) => Math.max(-1, Math.min(5, Math.round(n)));
  const byPath = new Map(opus.map((o) => [o.path, o]));
  const seen = new Set<string>();
  const out: MixedReview[] = [];
  for (const h of haiku) {
    if (seen.has(h.path)) continue;
    seen.add(h.path);
    const o = byPath.get(h.path);
    out.push(o ? { ...o, rating: clamp(o.rating), source: "opus", opusMissing: false }
      : { ...h, rating: clamp(h.rating), source: "haiku", opusMissing: keptForOpus(h.rating) });
  }
  for (const o of opus) if (!seen.has(o.path)) { seen.add(o.path); out.push({ ...o, rating: clamp(o.rating), source: "opus", opusMissing: false }); }
  return Promise.resolve(out);
}

/** Accepte un tableau ou { photos }, et des drapeaux en booléens ou en liste « flags ». */
function normalizeQuality(raw: unknown): QualityPhoto[] {
  const list = (Array.isArray(raw) ? raw : (raw as { photos?: unknown[] })?.photos ?? []) as Record<string, unknown>[];
  return list.map((r) => {
    const flags = Array.isArray(r.flags) ? (r.flags as string[]) : [];
    const has = (k: string, snake = k) => Boolean(r[k] ?? r[snake]) || flags.includes(snake) || flags.includes(k);
    return {
      path: String(r.path ?? ""),
      sharpness: Number(r.sharpness ?? 0),
      flou: has("flou"), surexposee: has("surexposee"), sousexposee: has("sousexposee"),
      doublonDe: (r.doublonDe ?? r.doublon_de ?? r.duplicateOf ?? null) as string | null,
      meilleureDuGroupe: has("meilleureDuGroupe", "meilleure_du_groupe"),
      groupId: (r.groupId ?? r.group_id ?? null) as number | null,
      erreur: (r.erreur ?? r.error ?? null) as string | null,
    };
  });
}

// ---------- démo (utilisée aussi par mock.ts) ----------

function hash(s: string) { let x = 0; for (const c of s) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x; }
export const REVIEW_MOCK = {
  /** Réponse fictive de quality_analyze : une rafale de 3 toutes les 7 photos, quelques floues. */
  quality(paths: string[]): QualityPhoto[] {
    const out: QualityPhoto[] = paths.map((path, i) => {
      const k = hash(path), sharp = k % 100;
      return { path, sharpness: sharp, flou: sharp < 18, surexposee: k % 23 === 0, sousexposee: k % 29 === 0,
        doublonDe: null, meilleureDuGroupe: false, groupId: i % 7 < 3 ? Math.floor(i / 7) : null, erreur: null };
    });
    const groups = new Map<number, QualityPhoto[]>();
    for (const q of out) if (q.groupId !== null) groups.set(q.groupId, [...(groups.get(q.groupId) ?? []), q]);
    for (const g of groups.values()) {
      if (g.length < 2) { g[0].groupId = null; continue; }
      const best = g.reduce((a, b) => (b.sharpness > a.sharpness ? b : a));
      for (const q of g) if (q === best) q.meilleureDuGroupe = true; else q.doublonDe = best.path;
    }
    return out;
  },
  /** Réponse fictive de ai_review_batch (2e passe : une note de plus, une rafale sur trois écartée). */
  batch(paths: string[], pass?: ReviewPass): BatchReview {
    const notes = ["Beau regard, lumière douce.", "Cadrage un peu serré.", "Expression naturelle.", "", "Yeux fermés."];
    return {
      summary: `Lot de ${paths.length} photos : série homogène, quelques expressions à revoir.`,
      photos: paths.map((p, i) => {
        const k = hash(p) % 10;
        const rating = k === 0 ? -1 : k < 4 ? 2 : k < 7 ? 3 : k < 9 ? 4 : 5;
        if (pass === "choix") return { index: i + 1, rating: k % 3 === 1 ? -1 : Math.min(5, rating + 1), issues: [], note: k % 3 === 1 ? "Moins bonne que sa voisine de rafale." : "Choisie par Opus." };
        return { index: i + 1, rating, issues: k === 0 ? ["yeux fermés"] : [], note: notes[k % 5] };
      }),
    };
  },
};

// ---------- état ----------

interface Row {
  p: ReviewPhoto; q: QualityPhoto | null;
  ai: BatchPhoto | null; aiStatus: "none" | "skip" | "ok" | "fail"; aiMsg: string;
  proposed: number | null; checked: boolean;
  /** Note ou case changée à la main : « Réessayer » n'y touche plus. */
  touched: boolean;
  /** Mode mixte : avis de chaque passe, et modèle dont vient la note affichée. */
  haiku: BatchPhoto | null; opus: BatchPhoto | null; opusSent: boolean; source: "" | "haiku" | "opus";
}
type Filter = "all" | "keep" | "reject" | "flou" | "dup" | "expo" | "fail" | "checked";
interface Batch { rows: Row[]; status: "wait" | "run" | "ok" | "fail"; msg: string; summary: string; model: ReviewModel; pass?: ReviewPass }

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const pct = (d: number, t: number) => (t ? Math.round((d / t) * 100) : 0);

function localIssues(q: QualityPhoto | null): string[] {
  if (!q) return [];
  const out: string[] = [];
  if (q.erreur) out.push("non lue");
  if (q.flou) out.push("flou");
  if (q.surexposee) out.push("surexposée");
  if (q.sousexposee) out.push("sous-exposée");
  if (q.doublonDe) out.push("doublon / rafale");
  return out;
}
/** Proposition : Claude d'abord ; sinon l'analyse locale propose seulement de rejeter les floues et les doublons. */
function propose(r: Row) {
  if (r.touched) return;
  if (r.ai && r.aiStatus === "ok") r.proposed = Math.max(-1, Math.min(5, Math.round(r.ai.rating)));
  else if (r.q?.flou || (r.q?.doublonDe && !r.q.meilleureDuGroupe)) r.proposed = -1;
  else r.proposed = null;
  r.checked = r.proposed !== null && r.proposed !== r.p.rating;
}
function contextLine(q: QualityPhoto | null): string {
  if (!q || q.erreur) return "";
  const parts = [`netteté ${Math.round(q.sharpness)}/100`, ...localIssues(q)];
  if (q.groupId !== null) parts.push(q.meilleureDuGroupe ? `rafale ${q.groupId} (la plus nette)` : `rafale ${q.groupId}`);
  return parts.join(", ");
}
const useful = (r: Row) => !r.q || !!r.q.erreur || (!r.q.flou && !(r.q.doublonDe && !r.q.meilleureDuGroupe));

// ---------- fenêtre ----------

let styled = false;
function injectStyle() {
  if (styled) return; styled = true;
  document.head.append(h("style", `
.rvw-opts { display: grid; gap: 10px; margin: 8px 0; }
.rvw-opts label.line { display: flex; gap: 8px; align-items: center; }
.rvw-cost { font-size: 12.5px; color: var(--fg2); }
.rvw-filters { display: flex; flex-wrap: wrap; gap: 4px; margin: 8px 0; }
.rvw-filters button { font-size: 12px; padding: 3px 10px; }
.rvw-filters button.on { background: var(--bg4); color: var(--fg); border-color: var(--line2); }
.rvw-bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 6px 0; font-size: 12.5px; }
.rvw-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.rvw-grid .rev.best { border-color: color-mix(in srgb, var(--accent) 60%, transparent); }
.rvw-grid .rev.fail { opacity: .75; }
.rvw-grid img { content-visibility: auto; }
.rvw-group { grid-column: 1 / -1; font-size: 12px; color: var(--fg2); margin-top: 6px; border-top: 1px solid var(--line); padding-top: 6px; }
.rvw-stars { display: flex; gap: 1px; font-size: 13px; }
.rvw-stars span { cursor: pointer; color: var(--fg3, #777); padding: 0 1px; }
.rvw-stars span.on { color: var(--accent); }
.rvw-stars span.rej.on { color: var(--red, #e5484d); }
.rvw-badge { font-size: 10.5px; padding: 0 5px; border-radius: 4px; background: var(--bg4); color: var(--fg2); }
.rvw-grid .rev-meta { flex-wrap: wrap; row-gap: 3px; }
.rvw-badge { white-space: nowrap; }
.rvw-pager { display: flex; gap: 8px; align-items: center; justify-content: center; margin: 10px 0; font-size: 12.5px; }
`));
}

/** Ouvre la fenêtre de tri par l'IA pour ces photos (les vidéos sont ignorées). */
export function openReview(photos: ReviewPhoto[], opts: ReviewOpts) {
  injectStyle();
  const list = photos.filter((p) => p.kind !== "video");
  if (!list.length) return toast("Aucune photo à analyser");
  const hasKey = !isTauri || !!settings.claudeKey;
  const rows: Row[] = list.map((p) => ({ p, q: null, ai: null, aiStatus: "none", aiMsg: "", proposed: null, checked: false, touched: false, haiku: null, opus: null, opusSent: false, source: "" }));
  let job = "";
  let cancelled = false;
  let batches: Batch[] = [];

  const m = modal(`✦ Trier avec l'IA · ${plural(list.length, "photo")}`, { wide: true, onClose: () => { cancelled = true; if (job) qualityCancel(job).catch(() => {}); } });

  // Résultats pas encore appliqués : un clic à côté ou Échap ne les jette pas.
  let fini = false;
  m.beforeClose = () => {
    if (fini || !rows.some((r) => r.q || r.ai || r.haiku || r.opusSent)) return true;
    void confirmBox("Fermer sans appliquer ?", "Les notes proposées seront perdues. Si Claude a regardé les photos, il faudra le payer à nouveau.", "Fermer quand même", true).then((ok) => { if (ok) { fini = true; m.close(); } });
    return false;
  };

  // --- réglages ---
  let mode: "free" | "claude" = hasKey ? "claude" : "free";
  let choice: ReviewChoice = savedChoice();
  const onlyUseful = h("input", { type: "checkbox", checked: true, onchange: () => refreshCost() }) as HTMLInputElement;
  const brief = h("input", { type: "text", placeholder: "Consigne facultative : « garder les plus naturelles », « mariée en priorité »…" }) as HTMLInputElement;
  const modelSel = h("select", { onchange: () => { choice = modelSel.value as ReviewChoice; localStorage.setItem("review-model", choice); refreshCost(); } },
    ...(Object.keys(CHOICES) as ReviewChoice[]).map((k) => h("option", { value: k, selected: k === choice }, CHOICES[k]))) as HTMLSelectElement;
  const cost = h("div.rvw-cost");
  const claudeBox = h("div.rvw-opts", h("label.line", "Claude :", modelSel), h("label.line", onlyUseful, "Envoyer à Claude seulement les photos utiles (sans les floues ni les doublons) — moins cher"), brief, cost);
  const segFree = h("button", { onclick: () => setMode("free") }, "Analyse gratuite (sans Claude)");
  const segClaude = h("button", { disabled: !hasKey, title: hasKey ? "" : "Ajoutez votre clé API Anthropic dans Réglages → Claude", onclick: () => setMode("claude") }, "Gratuite + Claude");
  function setMode(x: typeof mode) {
    mode = x; segFree.classList.toggle("on", x === "free"); segClaude.classList.toggle("on", x === "claude");
    claudeBox.style.display = x === "claude" ? "" : "none"; refreshCost();
  }
  function refreshCost() {
    const n = list.length, upTo = onlyUseful.checked ? "au plus " : "";
    const lots = `${plural(Math.ceil(n / BATCH_SIZE), "lot")} de ${BATCH_SIZE}`;
    if (choice === "mixte") {
      const a = estimateCost(n, HAIKU).usd, b = estimateCost(n, OPUS).usd;
      cost.textContent = `Coût estimé : 1re passe Haiku ${upTo}${fmtUsd(a)} pour ${plural(n, "photo")} (${lots}) · `
        + `2e passe Opus au plus ${fmtUsd(b)}, seulement sur les photos gardées par Haiku (souvent bien moins) · `
        + `total au plus ${fmtUsd(a + b)}. L'analyse gratuite ne coûte rien.`;
    } else {
      cost.textContent = `Coût estimé : ${upTo}${fmtUsd(estimateCost(n, choice).usd)} pour ${plural(n, "photo")} (${lots}). L'analyse gratuite ne coûte rien.`;
    }
  }

  const out = h("div");
  const runBtn = h("button.primary", { onclick: () => start() }, "Analyser") as HTMLButtonElement;
  m.body.append(
    h("p.muted.small", "D'abord une analyse gratuite sur votre ordinateur (netteté, exposition, rafales), puis Claude si vous le souhaitez. Rien n'est appliqué sans votre accord."),
    h("div.seg", segFree, segClaude),
    !hasKey ? h("p.muted.small", "Sans clé API Anthropic, seule l'analyse gratuite est possible (Réglages → Claude).") : null,
    claudeBox, out);
  m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), runBtn);
  setMode(mode);

  // --- progression ---
  const fill = h("div.fill");
  const label = h("div.progress-label", "Préparation…");
  /** Mode mixte : où en est chaque passe. */
  const passInfo = h("div.small.muted");
  const stopBtn = h("button", { onclick: () => { cancelled = true; if (job) qualityCancel(job).catch(() => {}); stopBtn.textContent = "Arrêt…"; (stopBtn as HTMLButtonElement).disabled = true; } }, "Arrêter");
  const setProg = (d: number, t: number, text: string) => { fill.style.width = pct(d, t) + "%"; label.textContent = text; };

  async function start() {
    runBtn.disabled = true; cancelled = false;
    claudeBox.style.display = "none";
    out.replaceChildren(h("div.progress", h("div.bar", fill), label));
    m.foot.replaceChildren(stopBtn);
    // 1) analyse locale
    job = "quality-" + Date.now();
    try {
      setProg(0, list.length, `Analyse gratuite · 0 / ${list.length}`);
      const qs = await qualityAnalyze(list.map((p) => p.path), job, (p) =>
        setProg(p.done, p.total, `Analyse gratuite · ${p.done.toLocaleString("fr-FR")} / ${p.total.toLocaleString("fr-FR")} · ${pct(p.done, p.total)} %${p.name ? " · " + p.name : ""}`));
      const byPath = new Map(qs.map((q) => [q.path, q]));
      for (const r of rows) r.q = byPath.get(r.p.path) ?? null;
    } catch (e) {
      if (cancelled) return showResults("Analyse arrêtée.");
      out.append(h("div.card.err", "Analyse gratuite impossible : " + String(e) + (mode === "claude" ? " — Claude regardera toutes les photos." : "")));
    }
    job = "";
    for (const r of rows) propose(r);
    if (cancelled) return showResults("Analyse arrêtée.");
    if (mode === "free") return showResults();
    // 2) Claude par lots
    const send = rows.filter((r) => !onlyUseful.checked || useful(r));
    for (const r of rows) if (!send.includes(r)) r.aiStatus = "skip";
    batches = [];
    if (choice === "mixte") {
      out.append(passInfo);
      const nb = makeBatches(send, HAIKU, "tri");
      await runBatches(nb, `1re passe · Haiku écarte le raté · ${plural(send.length, "photo")} (≈ ${fmtUsd(estimateCost(send.length, HAIKU).usd)})`);
      if (!cancelled) await opusPass();
      await mergeMixed();
    } else {
      await runBatches(makeBatches(send, choice), `${plural(send.length, "photo")} envoyées à Claude (≈ ${fmtUsd(estimateCost(send.length, choice).usd)})`);
    }
    showResults(cancelled ? "Claude arrêté : les lots restants ne sont pas analysés." : undefined);
  }

  function makeBatches(send: Row[], model: ReviewModel, pass?: ReviewPass): Batch[] {
    const nb: Batch[] = [];
    for (let i = 0; i < send.length; i += BATCH_SIZE) nb.push({ rows: send.slice(i, i + BATCH_SIZE), status: "wait", msg: "", summary: "", model, pass });
    batches.push(...nb);
    return nb;
  }

  /** Mode mixte : où en est chaque passe (photos vues / à voir). */
  function updatePassInfo() {
    const c = (f: (r: Row) => boolean) => rows.reduce((s, r) => s + (f(r) ? 1 : 0), 0);
    const toSort = c((r) => r.aiStatus !== "skip"), sorted = c((r) => !!r.haiku);
    const kept = c((r) => !!r.haiku && keptForOpus(r.haiku.rating)), picked = c((r) => !!r.opus);
    passInfo.textContent = `1re passe (Haiku) : ${sorted.toLocaleString("fr-FR")} / ${toSort.toLocaleString("fr-FR")} photos · `
      + (sorted ? `${plural(kept, "gardée")} · ` : "")
      + `2e passe (Opus) : ${c((r) => r.opusSent) ? `${picked.toLocaleString("fr-FR")} / ${kept.toLocaleString("fr-FR")} photos` : "en attente"}`;
  }

  /** 2e passe : Opus regarde les photos gardées par Haiku qu'il n'a pas encore vues. */
  async function opusPass() {
    const kept = rows.filter((r) => r.haiku && keptForOpus(r.haiku.rating) && !r.opusSent);
    if (!kept.length) return;
    for (const r of kept) r.opusSent = true;
    const nb = makeBatches(kept, OPUS, "choix");
    await runBatches(nb, `2e passe · Opus choisit les meilleures · ${plural(kept.length, "photo gardée", "photos gardées")} par Haiku (≈ ${fmtUsd(estimateCost(kept.length, OPUS).usd)})`);
  }

  /** Fusion des deux passes : note d'Opus pour les photos qu'il a vues, de Haiku pour les autres. */
  async function mergeMixed() {
    const pr = (r: Row, a: BatchPhoto): PathReview => ({ path: r.p.path, rating: a.rating, issues: a.issues ?? [], note: a.note ?? "" });
    const haiku = rows.filter((r) => r.haiku).map((r) => pr(r, r.haiku!));
    const opus = rows.filter((r) => r.opus).map((r) => pr(r, r.opus!));
    let merged: MixedReview[];
    try { merged = await aiMergeMixed(haiku, opus); } catch (e) { toast("Fusion des deux passes impossible : " + String(e), "err", 6000); return; }
    const byPath = new Map(rows.map((r) => [r.p.path, r]));
    for (const m of merged) {
      const r = byPath.get(m.path);
      if (!r) continue;
      r.ai = { index: 0, rating: m.rating, issues: m.issues, note: m.note };
      r.aiStatus = "ok"; r.source = m.source;
      if (m.source === "opus") r.aiMsg = "";
      else if (m.opusMissing) r.aiMsg = r.aiMsg || "Note de Haiku seulement : pas vue par Opus.";
      propose(r);
    }
  }

  async function runBatches(list: Batch[], what: string) {
    const todo = list.filter((b) => b.status === "wait" || b.status === "fail");
    todo.forEach((b) => { b.status = "wait"; });
    let done = 0;
    const passName = (b?: Batch) => b?.pass === "tri" ? "1re passe · Haiku" : b?.pass === "choix" ? "2e passe · Opus" : "Claude";
    const show = () => { setProg(done, todo.length, `${passName(todo[Math.min(done, todo.length - 1)])} · Lot ${Math.min(done + 1, todo.length)}/${todo.length} · ${what}`); updatePassInfo(); };
    show();
    let next = 0;
    const worker = async () => {
      while (!cancelled) {
        const b = todo[next++];
        if (!b) return;
        b.status = "run";
        try {
          const res = await aiReviewBatch(settings.claudeKey, b.model, b.rows.map((r) => r.p.path), brief.value, b.rows.map((r) => contextLine(r.q)), b.pass);
          if (cancelled) { b.status = "wait"; return; } // arrêté : le lot pourra être relancé
          if (res.refused) throw new Error(res.message || "Claude a refusé d'analyser ce lot");
          b.summary = res.summary || "";
          const got = new Map(res.photos.map((x) => [x.index, x]));
          b.rows.forEach((r, i) => {
            const a = got.get(i + 1);
            if (b.pass === "choix") {
              // 2e passe : sans avis d'Opus, la note de Haiku reste.
              if (a) { r.opus = a; r.ai = a; r.source = "opus"; r.aiMsg = ""; } else r.aiMsg = "Note de Haiku seulement : Opus n'a pas répondu pour cette photo.";
            } else if (a) {
              r.ai = a; r.aiStatus = "ok"; r.aiMsg = "";
              if (b.pass === "tri") { r.haiku = a; r.source = "haiku"; }
            } else { r.aiStatus = "fail"; r.aiMsg = "Non analysée par Claude"; }
            propose(r);
          });
          b.status = "ok";
        } catch (e) {
          if (cancelled) { b.status = "wait"; return; }
          b.status = "fail"; b.msg = String(e);
          for (const r of b.rows) {
            if (b.pass === "choix") r.aiMsg = "Note de Haiku seulement (Opus : " + String(e) + ")";
            else { r.aiStatus = "fail"; r.aiMsg = "Non analysée : " + String(e); }
            propose(r);
          }
        }
        done++; show();
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
  }

  // --- résultats ---
  let filter: Filter = "all";
  let page = 0;
  const grid = h("div.rvw-grid");
  const filters = h("div.rvw-filters");
  const pager = h("div.rvw-pager");
  const countEl = h("span");
  const applyBtn = h("button.primary", { onclick: () => apply() }) as HTMLButtonElement;

  const match = (r: Row, f: Filter) =>
    f === "all" ? true
    : f === "keep" ? (r.proposed ?? -2) >= 4
    : f === "reject" ? r.proposed === -1
    : f === "flou" ? !!r.q?.flou
    : f === "dup" ? r.q?.groupId != null
    : f === "expo" ? !!(r.q?.surexposee || r.q?.sousexposee)
    : f === "fail" ? r.aiStatus === "fail" || (r.opusSent && !r.opus)
    : r.checked;

  function view(): Row[] {
    const v = rows.filter((r) => match(r, filter));
    // Vue rafales : regroupées, la meilleure en premier.
    if (filter === "dup") v.sort((a, b) => (a.q!.groupId! - b.q!.groupId!) || Number(b.q!.meilleureDuGroupe) - Number(a.q!.meilleureDuGroupe));
    return v;
  }

  function starsEdit(r: Row, card: () => void): HTMLElement {
    const set = (n: number) => { r.touched = true; r.proposed = r.proposed === n ? null : n; r.checked = r.proposed !== null && r.proposed !== r.p.rating; card(); updateCount(); };
    return h("div.rvw-stars", { title: "Note proposée (cliquez pour la changer)" },
      ...[1, 2, 3, 4, 5].map((n) => h("span" + ((r.proposed ?? 0) >= n ? ".on" : ""), { onclick: (e: Event) => { e.preventDefault(); set(n); } }, "★")),
      h("span.rej" + (r.proposed === -1 ? ".on" : ""), { title: "Rejeter", onclick: (e: Event) => { e.preventDefault(); set(-1); } }, "✕"));
  }

  function cardOf(r: Row): HTMLElement {
    const issues = [...new Set([...localIssues(r.q), ...(r.ai?.issues ?? [])])];
    let el: HTMLElement;
    const redraw = () => { const n = cardOf(r); el.replaceWith(n); };
    const cb = h("input", { type: "checkbox", checked: r.checked, disabled: r.proposed === null,
      onchange: () => { r.touched = true; r.checked = cb.checked; updateCount(); } }) as HTMLInputElement;
    el = h("label.rev" + (r.proposed === -1 ? ".bad" : "") + (r.q?.meilleureDuGroupe ? ".best" : "") + (r.aiStatus === "fail" ? ".fail" : ""),
      h("img", { src: fileUrl("thumb", r.p.path, r.p.mtime), loading: "lazy", decoding: "async", alt: "" }),
      h("div.rev-meta", cb, starsEdit(r, redraw),
        r.q && !r.q.erreur ? h("span.rvw-badge", { title: "Netteté relative à la série" }, "net " + Math.round(r.q.sharpness)) : null,
        r.q?.meilleureDuGroupe ? h("span.rvw-badge", { title: "La plus nette de la rafale" }, "★ meilleure") : null,
        r.source ? h("span.rvw-badge", { title: r.source === "opus" ? "Note choisie par Claude Opus (2e passe)" : "Note de Claude Haiku (1re passe)" }, r.source === "opus" ? "Opus" : "Haiku") : null),
      h("div.small.muted", r.p.name + (r.p.rating !== 0 ? " · actuelle " + stars(r.p.rating) : "")),
      issues.length ? h("div.issues", issues.join(" · ")) : null,
      r.ai?.note ? h("div.small.muted", r.ai.note) : null,
      r.aiStatus === "fail" || r.aiMsg ? h("div.issues", r.aiMsg) : null);
    return el;
  }

  function renderGrid() {
    const v = view();
    const pages = Math.max(1, Math.ceil(v.length / PAGE));
    page = Math.min(page, pages - 1);
    const slice = v.slice(page * PAGE, page * PAGE + PAGE);
    const cells: HTMLElement[] = [];
    let lastGroup: number | null = null;
    for (const r of slice) {
      if (filter === "dup" && r.q?.groupId !== lastGroup) {
        lastGroup = r.q!.groupId;
        const n = rows.filter((x) => x.q?.groupId === lastGroup).length;
        cells.push(h("div.rvw-group", `Rafale / doublons · ${plural(n, "photo")} · la plus nette est marquée « ★ meilleure »`));
      }
      cells.push(cardOf(r));
    }
    grid.replaceChildren(...(cells.length ? cells : [h("p.muted.small", "Aucune photo dans ce filtre.")]));
    pager.replaceChildren(...(pages > 1 ? [
      h("button.mini", { disabled: page === 0, onclick: () => { page--; renderGrid(); m.body.scrollTop = 0; } }, "‹ Précédentes"),
      h("span", `Page ${page + 1} / ${pages} · ${plural(v.length, "photo")}`),
      h("button.mini", { disabled: page >= pages - 1, onclick: () => { page++; renderGrid(); m.body.scrollTop = 0; } }, "Suivantes ›"),
    ] : []));
  }

  function renderFilters() {
    const defs: [Filter, string][] = [["all", "Toutes"], ["keep", "À garder ★★★★+"], ["reject", "À rejeter"], ["flou", "Flous"], ["dup", "Doublons / rafales"], ["expo", "Exposition"], ["fail", "Non analysées"], ["checked", "Cochées"]];
    filters.replaceChildren(...defs.map(([f, t]) => {
      const n = rows.reduce((s, r) => s + (match(r, f) ? 1 : 0), 0);
      if (!n && f !== "all" && f !== filter) return null;
      return h("button" + (f === filter ? ".on" : ""), { onclick: () => { filter = f; page = 0; renderFilters(); renderGrid(); } }, `${t} (${n.toLocaleString("fr-FR")})`);
    }).filter(Boolean) as HTMLElement[]);
  }

  function updateCount() {
    const n = rows.reduce((s, r) => s + (r.checked && r.proposed !== null ? 1 : 0), 0);
    countEl.textContent = `${plural(n, "note cochée", "notes cochées")}`;
    applyBtn.textContent = `Appliquer les notes cochées (${n.toLocaleString("fr-FR")})`;
    applyBtn.disabled = n === 0;
  }
  function checkAll(on: boolean) {
    for (const r of rows) if (match(r, filter) && r.proposed !== null && r.checked !== on) { r.checked = on; r.touched = true; }
    renderGrid(); updateCount(); if (filter === "checked") renderFilters();
  }

  function summary(): string {
    const c = (f: (r: Row) => boolean) => rows.reduce((s, r) => s + (f(r) ? 1 : 0), 0);
    const groups = new Set(rows.filter((r) => r.q?.groupId != null).map((r) => r.q!.groupId)).size;
    const parts = [`${plural(rows.length, "photo analysée", "photos analysées")}`];
    if (rows.some((r) => r.q)) {
      parts.push(`${plural(c((r) => !!r.q?.flou), "floue")}`, `${plural(groups, "rafale")} (${plural(c((r) => r.q?.groupId != null), "photo")})`,
        `${plural(c((r) => !!(r.q?.surexposee || r.q?.sousexposee)), "souci", "soucis")} d'exposition`);
    }
    const ai = c((r) => r.aiStatus === "ok");
    const byOpus = c((r) => !!r.opus), byHaiku = c((r) => !!r.haiku);
    if (byHaiku) parts.push(`Haiku a trié ${plural(byHaiku, "photo")} (${plural(c((r) => !!r.haiku && !keptForOpus(r.haiku.rating)), "écartée")}), Opus a choisi parmi ${plural(byOpus, "photo gardée", "photos gardées")}`);
    else if (ai) parts.push(`Claude a noté ${plural(ai, "photo")}`);
    parts.push(`${plural(c((r) => (r.proposed ?? -2) >= 4), "photo")} à garder, ${plural(c((r) => r.proposed === -1), "photo")} à rejeter`);
    return parts.join(" · ") + ".";
  }

  function showResults(notice?: string) {
    const failed = batches.filter((b) => b.status === "fail" || b.status === "wait");
    const notes = batches.map((b) => b.summary).filter(Boolean);
    out.replaceChildren(
      notice ? h("div.card.err", notice) : null,
      h("div.card.soft", summary()),
      notes.length ? h("details", h("summary.small", `Remarques de Claude (${notes.length} ${notes.length > 1 ? "lots" : "lot"})`), ...notes.map((t, i) => h("p.small.muted", `Lot ${i + 1} : ${t}`))) : null,
      failed.length ? h("div.card.err", `${plural(failed.length, "lot")} non analysé${failed.length > 1 ? "s" : ""}. `,
        h("button.mini", { onclick: async () => {
          cancelled = false; out.replaceChildren(h("div.progress", h("div.bar", fill), label)); m.foot.replaceChildren(stopBtn);
          (stopBtn as HTMLButtonElement).disabled = false; stopBtn.textContent = "Arrêter";
          if (rows.some((r) => r.haiku || r.opusSent)) out.append(passInfo);
          await runBatches(batches, "nouvel essai");
          if (batches.some((b) => b.pass)) { if (!cancelled) await opusPass(); await mergeMixed(); }
          showResults(cancelled ? "Claude arrêté." : undefined);
        } }, "Réessayer")) : null,
      filters,
      h("div.rvw-bar", countEl, h("button.mini", { onclick: () => checkAll(true) }, "Tout cocher (filtre)"), h("button.mini", { onclick: () => checkAll(false) }, "Tout décocher (filtre)")),
      grid, pager);
    renderFilters(); renderGrid(); updateCount();
    m.foot.replaceChildren(h("button", { onclick: () => m.close() }, "Fermer"), applyBtn);
  }

  async function apply() {
    const changes = rows.filter((r) => r.checked && r.proposed !== null).map((r) => ({ path: r.p.path, rating: r.proposed! }));
    if (!changes.length) return;
    applyBtn.disabled = true; applyBtn.textContent = "Application…";
    try {
      await opts.applyRatings(changes);
      fini = true; m.close(); opts.onApplied();
      toast(`${plural(changes.length, "note appliquée", "notes appliquées")}${opts.undoable === false ? "" : " (Ctrl+Z pour annuler)"}`, "ok");
    } catch (e) { toast("Notes non appliquées : " + String(e), "err", 6000); updateCount(); }
  }
}

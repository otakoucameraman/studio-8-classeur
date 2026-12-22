// « Ranger avec Claude » : Claude regarde un dossier et propose une arborescence, des
// déplacements, des renommages et des couleurs. Rien n'est fait sans votre accord :
// vous relisez, décochez ce qui ne vous plaît pas, puis appliquez.
import { api, isTauri, Color } from "./api";
import { h, modal, toast, confirmBox, plural, settings, saveSettings } from "./ui";
import { TONES, folderIcon, setFolderColor } from "./icons";
import { background } from "./background";
import { chooseDisk, isSystemPlace } from "./diskorg";

export type OrganizeAction = "createFolder" | "move" | "rename" | "colorFolder" | "labelFiles";
export interface OrganizeStep {
  id: number; action: OrganizeAction;
  from: string | null; to: string | null; name: string | null; tone: string | null; label: string | null;
  paths: string[]; reason: string;
  /** Ajoutés par la vérification de l'application. */
  problem?: string; note?: string; fileCount: number;
}
export interface OrganizePlan {
  summary: string; observations: string[]; tree: string[];
  legend: { tone: string; meaning: string }[]; steps: OrganizeStep[];
}
export interface OrganizeResult { id: number; ok: boolean; message: string; newPath?: string; moves: [string, string][] }

async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export function organizePropose(key: string, root: string, brief: string): Promise<OrganizePlan> {
  if (!isTauri) return new Promise((r) => setTimeout(() => r(organizeMockPlan(root)), 1200));
  return invoke<OrganizePlan>("organize_propose", { key, root, brief });
}
/** Applique les étapes (dans l'ordre sûr : couleurs de photos, création, déplacements, renommages, couleurs de dossiers). */
export function organizeApply(root: string, steps: OrganizeStep[]): Promise<OrganizeResult[]> {
  if (!isTauri) return new Promise((r) => setTimeout(() => r(steps.map((s) => ({ id: s.id, ok: true, message: "Fait (démo)", newPath: s.to ?? undefined, moves: [] }))), 250));
  return invoke<OrganizeResult[]>("organize_apply", { root, steps });
}

/** Plan de démonstration (hors application). */
export function organizeMockPlan(root: string): OrganizePlan {
  const p = (...x: string[]) => [root, ...x].join("/");
  const st = (id: number, action: OrganizeAction, o: Partial<OrganizeStep>): OrganizeStep =>
    ({ id, action, from: null, to: null, name: null, tone: null, label: null, paths: [], reason: "", fileCount: 0, ...o });
  return {
    summary: "Ce dossier mélange trois shootings clients, un mariage et des fichiers en vrac. Les dates vont de mars à mai 2026.",
    observations: [
      "12 fichiers en vrac à la racine, issus du mariage Kouamé (même appareil, même jour).",
      "« Nouveau dossier » et « DSC_tri » n'ont pas de nom parlant.",
      "48 doublons probables entre « Awa » et « Awa copie ».",
      "2 dossiers vides (non supprimés : à vous de voir).",
    ],
    tree: ["PHOTOS", "  CLIENTS", "    2026", "      Mars", "        Awa - 14 mars", "          02_SELECTION", "  MARIAGES", "    2026", "      Kouamé & Ama", "PHOTOS RETOUCHEES", "  2026", "    Mars", "      Awa - 14 mars"],
    legend: [{ tone: "red", meaning: "À livrer" }, { tone: "amber", meaning: "En retouche" }, { tone: "green", meaning: "Livré" }],
    steps: [
      st(1, "createFolder", { to: p("PHOTOS", "CLIENTS", "2026", "Mars"), reason: "Dossier du mois du shooting d'Awa." }),
      st(2, "createFolder", { to: p("PHOTOS", "MARIAGES", "2026"), reason: "Dossier de l'année des mariages." }),
      st(3, "move", { paths: [p("Awa")], to: p("PHOTOS", "CLIENTS", "2026", "Mars"), reason: "Shooting portrait d'Awa du 14 mars.", fileCount: 186 }),
      st(4, "move", { paths: [p("Nouveau dossier")], to: p("PHOTOS", "MARIAGES", "2026"), reason: "Contient le mariage Kouamé (vignettes).", fileCount: 1240, note: "gros déplacement" }),
      st(5, "rename", { from: p("PHOTOS", "CLIENTS", "2026", "Mars", "Awa"), name: "Awa - 14 mars", reason: "Nom du client suivi de la date, selon la convention." }),
      st(6, "rename", { from: p("PHOTOS", "MARIAGES", "2026", "Nouveau dossier"), name: "Kouamé & Ama", reason: "Nom par défaut remplacé par celui des mariés." }),
      st(7, "colorFolder", { to: p("PHOTOS", "MARIAGES", "2026", "Kouamé & Ama"), tone: "red", reason: "Pas encore de photos retouchées." }),
      st(8, "colorFolder", { to: p("PHOTOS", "CLIENTS", "2026", "Mars", "Awa - 14 mars"), tone: "green", reason: "Ses photos retouchées sont prêtes dans PHOTOS RETOUCHEES." }),
      st(9, "labelFiles", { paths: [p("Awa", "DSC_0012.NEF"), p("Awa", "DSC_0031.NEF")], label: "red", reason: "Photos notées 5★ mais pas encore retouchées.", fileCount: 2 }),
      st(10, "move", { paths: [p("ailleurs")], to: p("PHOTOS"), reason: "Exemple d'étape refusée.", problem: "« ailleurs » est introuvable" }),
    ],
  };
}
export const ORGANIZE_MOCK_PLAN = organizeMockPlan("/Volumes/Baladeur 1");

// ---------- outils ----------

const sepOf = (p: string) => (p.includes("\\") && !p.includes("/") ? "\\" : "/");
const isInside = (p: string, parent: string) => p === parent || p.startsWith(parent + sepOf(parent));
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const rel = (root: string, p: string | null) => !p ? "?" : p === root ? base(root) : isInside(p, root) ? p.slice(root.length + 1) : p;
const toneName = (t: string | null) => TONES.find(([k]) => k === t)?.[1] ?? t ?? "?";
const labelName = (l: string | null) => !l || l === "none" ? "aucune" : settings.labels?.[l as Color]?.name ?? l;
const join = (dir: string, name: string) => dir + sepOf(dir) + name;
const parentOf = (p: string) => p.slice(0, Math.max(0, p.length - base(p).length - 1));
const moveItems = (s: OrganizeStep) => [...(s.from ? [s.from] : []), ...s.paths.filter((x) => x !== s.from)];
const dot = (t: string) => h("span.tone-dot.t-" + t, { style: "display:inline-block;width:12px;height:12px;cursor:default;vertical-align:-1px;flex:none" });

/** Ordre d'application, aussi ordre d'affichage. */
const GROUPS: [OrganizeAction, string][] = [
  ["labelFiles", "Couleurs des photos"], ["createFolder", "Nouveaux dossiers"], ["move", "Déplacements"],
  ["rename", "Renommages"], ["colorFolder", "Couleurs des dossiers"],
];

/** Chemins que l'étape fait apparaître (dossier créé, éléments déplacés, nouveau nom). */
function products(s: OrganizeStep): string[] {
  switch (s.action) {
    case "createFolder": return s.to && !s.note?.startsWith("existe déjà") ? [s.to] : [];
    case "move": return s.to ? moveItems(s).map((x) => join(s.to!, base(x))) : [];
    case "rename": return s.from && s.name ? [join(parentOf(s.from), s.name.trim())] : [];
    default: return [];
  }
}
/** Chemins dont l'étape a besoin. */
function needs(s: OrganizeStep): string[] {
  switch (s.action) {
    case "move": case "colorFolder": return s.to ? [s.to] : [];
    case "rename": return s.from ? [s.from] : [];
    default: return [];
  }
}
/** Étapes dans l'ordre d'application. Couleurs de dossiers : du parent vers les sous-dossiers (le parent efface celles des enfants). */
function applyOrder(steps: OrganizeStep[]): OrganizeStep[] {
  const order = GROUPS.map(([a]) => a);
  return [...steps].sort((a, b) => order.indexOf(a.action) - order.indexOf(b.action)
    || (a.action === "colorFolder" ? (a.to ?? "").length - (b.to ?? "").length : 0));
}
/** Pour chaque étape, les étapes précédentes dont elle dépend (ex. renommer un dossier qu'un déplacement amène). */
function dependencies(ordered: OrganizeStep[]): Map<OrganizeStep, OrganizeStep[]> {
  const out = new Map<OrganizeStep, OrganizeStep[]>();
  ordered.forEach((s, i) => {
    const need = needs(s);
    out.set(s, ordered.slice(0, i).filter((u) => products(u).some((p) => need.some((n) => isInside(n, p)))));
  });
  return out;
}

function describeStep(root: string, s: OrganizeStep): HTMLElement {
  switch (s.action) {
    case "createFolder": return h("span", "Créer ", h("b", base(s.to ?? "")), h("span.muted", ` dans ${rel(root, s.to ? s.to.slice(0, s.to.length - base(s.to).length - 1) : null)}`));
    case "move": {
      const items = moveItems(s);
      return h("span", "Déplacer ", h("b", base(items[0] ?? "")), items.length > 1 ? ` et ${plural(items.length - 1, "autre")}` : "",
        " → ", h("b", rel(root, s.to)), s.fileCount ? h("span.muted", ` (${plural(s.fileCount, "fichier")})`) : null);
    }
    case "rename": return h("span", "Renommer ", h("b", base(s.from ?? "")), " en ", h("b", s.name ?? "?"));
    case "colorFolder": return h("span", { style: "display:inline-flex;gap:6px;align-items:center" }, dot(s.tone ?? "plain"), h("b", base(s.to ?? "")), ` en ${toneName(s.tone)}`);
    case "labelFiles": return h("span", { style: "display:inline-flex;gap:6px;align-items:center" }, s.label && s.label !== "none" ? dot(s.label) : null,
      `Couleur ${labelName(s.label)} sur ${plural(s.paths.length, "photo")}`);
  }
}

/** Les couleurs choisies suivent les dossiers déplacés ou renommés (comme dans le navigateur). */
function rekeyColors(moves: [string, string][]) {
  let changed = false;
  for (const [from, to] of moves) for (const k of Object.keys(settings.folderColors)) {
    if (!isInside(k, from)) continue;
    settings.folderColors[to + k.slice(from.length)] = settings.folderColors[k];
    delete settings.folderColors[k]; changed = true;
  }
  if (changed) saveSettings();
}

// ---------- fenêtre ----------

export async function openOrganizer(root: string, deps0: { refresh(): void }) {
  if (isSystemPlace(root)) return chooseDisk();
  if (!settings.claudeKey && isTauri) return toast("Ajoutez votre clé API Anthropic dans Réglages → Claude", "err", 6000);
  let busy = false;
  const m = modal(`✦ Ranger avec Claude · ${base(root)}`, { wide: true });
  const brief = h("textarea", { rows: 3, style: "width:100%;resize:vertical",
    placeholder: "Ce que vous voulez (facultatif). Ex. : « Range par client et par date, mets en rouge ce qui reste à livrer »" }) as HTMLTextAreaElement;
  const out = h("div");
  const ask = h("button.primary", { onclick: () => run() }, "Demander à Claude") as HTMLButtonElement;
  m.body.append(
    h("p.muted.small", "Claude regarde tout le dossier (sous-dossiers compris) et vous propose un rangement : arborescence, déplacements, noms et couleurs. ",
      h("b", "Rien n'est modifié"), " avant que vous ayez relu et cliqué sur « Appliquer ». Aucun fichier n'est supprimé."),
    h("div.path", root), h("label.small", "Ce que vous voulez"), brief, out);
  m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), ask);
  // Pendant l'application, la fenêtre ne se ferme pas (Échap, clic à côté, ✕) : sinon on perdrait l'annulation.
  const xBtn = m.el.querySelector(".modal-head button") as HTMLButtonElement | null;
  const backdrop = m.el.parentElement!;
  const guardKey = (e: KeyboardEvent) => { if (busy && e.key === "Escape") { e.stopPropagation(); toast("Rangement en cours : attendez la fin."); } };
  const guardMouse = (e: MouseEvent) => { if (busy && e.target === backdrop) e.stopPropagation(); };
  window.addEventListener("keydown", guardKey, true);
  document.body.addEventListener("mousedown", guardMouse, true);
  // Pendant que Claude réfléchit, fermer la fenêtre la met en arrière-plan.
  const bg = background(m, `Ranger avec Claude · ${base(root)}`);
  const hideOrClose = m.beforeClose!;
  m.beforeClose = () => {
    if (busy || !hideOrClose()) return false;
    window.removeEventListener("keydown", guardKey, true); document.body.removeEventListener("mousedown", guardMouse, true);
    return true;
  };

  async function run() {
    ask.disabled = true;
    const [cancel0] = [...m.foot.childNodes];
    const hideBtn = bg.button();
    cancel0.replaceWith(hideBtn);
    bg.start("Claude regarde le dossier et prépare un plan…");
    const t0 = Date.now();
    const msg = h("span", "Claude parcourt le dossier…");
    const tick = setInterval(() => {
      const s = Math.round((Date.now() - t0) / 1000);
      msg.textContent = s < 8 ? "Claude parcourt le dossier…" : s < 25 ? `Claude regarde les photos et réfléchit… (${s} s)` : `Claude prépare le plan, encore un peu… (${s} s)`;
    }, 1000);
    out.replaceChildren(h("div.loading", h("div.spinner"), msg));
    try {
      const plan = await organizePropose(settings.claudeKey, root, brief.value);
      showPlan(plan);
      bg.end(plan.steps.length ? "Le plan est prêt : relisez-le avant d'appliquer." : "Claude ne propose aucun déplacement.");
    } catch (e) {
      hideBtn.replaceWith(cancel0);
      bg.end("Claude n'a pas pu préparer le plan.", true);
      out.replaceChildren(h("div.card.err", String(e)));
      ask.disabled = false;
    } finally { clearInterval(tick); }
  }

  function showPlan(plan: OrganizePlan) {
    // Indexé par étape (et non par numéro) : deux étapes au même numéro ne se mélangent pas.
    const checks = new Map<OrganizeStep, HTMLInputElement>();
    const status = new Map<OrganizeStep, HTMLElement>();
    const hints = new Map<OrganizeStep, HTMLElement>();
    const ordered = applyOrder(plan.steps);
    const deps = dependencies(ordered);
    const syncs: (() => void)[] = [];
    // Les gros déplacements restent décochés : à vérifier avant.
    const isBig = (s: OrganizeStep) => s.action === "move" && s.fileCount > 200;
    const byDefault = (s: OrganizeStep) => !s.problem && !isBig(s);
    /** Une étape qui dépend d'une étape décochée est décochée et grisée (elle échouerait seule). */
    const refreshDeps = () => {
      for (const s of ordered) {
        if (s.problem) continue;
        const cb = checks.get(s)!;
        const off = deps.get(s)!.filter((u) => !checks.get(u)!.checked);
        if (off.length) { cb.checked = false; cb.disabled = true; }
        else if (cb.disabled) { cb.disabled = false; cb.checked = byDefault(s); }
        const hint = hints.get(s)!;
        hint.hidden = !off.length;
        hint.textContent = off.length ? `Dépend d'une étape décochée (${off.map((u) => describeStep(root, u).textContent).join(" ; ")}) : cochez-la d'abord.` : "";
      }
      syncs.forEach((f) => f());
    };
    const sections: HTMLElement[] = [];
    for (const [action, title] of GROUPS) {
      const list = plan.steps.filter((s) => s.action === action);
      if (!list.length) continue;
      const boxes: HTMLInputElement[] = [];
      const all = h("input", { type: "checkbox", title: "Tout cocher / décocher" }) as HTMLInputElement;
      const sync = () => { const on = boxes.filter((b) => !b.disabled); all.checked = on.length > 0 && on.every((b) => b.checked); all.indeterminate = !all.checked && on.some((b) => b.checked); };
      syncs.push(sync);
      all.onchange = () => { boxes.forEach((b) => { if (!b.disabled) b.checked = all.checked; }); refreshDeps(); };
      const rows = list.map((s) => {
        const big = isBig(s);
        const cb = h("input", { type: "checkbox", checked: byDefault(s), disabled: !!s.problem, onchange: refreshDeps }) as HTMLInputElement;
        boxes.push(cb); checks.set(s, cb);
        const st = h("span", { style: "margin-left:auto;flex:none" });
        status.set(s, st);
        const hint = h("div.small", { style: "color:var(--amber, #f3ad46)", hidden: true });
        hints.set(s, hint);
        return h("label", { style: "display:flex;gap:8px;align-items:flex-start;padding:5px 0;border-top:1px solid var(--line)" + (s.problem ? ";opacity:.6" : "") },
          cb, h("div", { style: "flex:1;min-width:0" }, describeStep(root, s),
            s.reason ? h("div.small.muted", s.reason) : null,
            s.problem ? h("div.small", { style: "color:var(--red)" }, "✕ Impossible : " + s.problem) : null,
            big ? h("div.small", { style: "color:var(--amber, #f3ad46)" }, `Gros déplacement (${plural(s.fileCount, "fichier")}) : décoché par prudence, cochez-le si c'est bon.`) : null,
            hint,
            s.note ? h("div.small.muted", "ℹ " + s.note) : null),
          st);
      });
      sections.push(h("div.card", { style: "margin-top:10px" }, h("div", { style: "display:flex;gap:8px;align-items:center;font-weight:600" }, all, `${title} (${list.length})`), ...rows));
    }
    refreshDeps();
    const tree = h("div", { style: "font:12.5px/1.7 ui-monospace,Menlo,Consolas,monospace;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 10px;max-height:260px;overflow:auto" },
      ...plan.tree.map((line) => {
        const depth = Math.floor((line.length - line.trimStart().length) / 2);
        const name = line.trim();
        return h("div", { style: `padding-left:${depth * 18}px;display:flex;gap:6px;align-items:center;white-space:nowrap` }, folderIcon(name, "s"), name);
      }));
    out.replaceChildren(
      h("div.card.soft", plan.summary),
      plan.observations.length ? h("div", { style: "margin-top:10px" }, h("b", "Ce que Claude a remarqué"), h("ul", { style: "margin:4px 0 0 18px" }, ...plan.observations.map((o) => h("li.small", o)))) : null,
      plan.tree.length ? h("div", { style: "margin-top:10px" }, h("b", "Rangement proposé"), tree) : null,
      plan.legend.length ? h("div", { style: "margin-top:10px" }, h("b", "Code couleur"),
        h("div", { style: "display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:4px" }, ...plan.legend.map((l) =>
          h("span", { style: "display:inline-flex;gap:6px;align-items:center" }, dot(l.tone), h("b", toneName(l.tone)), "= " + l.meaning)))) : null,
      sections.length ? h("div", { style: "margin-top:12px" }, h("b", "Étapes"), h("span.muted.small", " — décochez ce que vous ne voulez pas"), ...sections)
        : h("p.muted", "Claude ne propose aucun déplacement ici. Il n'y a rien à appliquer."),
    );
    const apply = h("button.primary", { onclick: () => doApply() }, "Appliquer la sélection") as HTMLButtonElement;
    const again = h("button", { onclick: () => { m.foot.replaceChildren(h("button", { onclick: () => m.close() }, "Annuler"), ask); run(); } }, "Redemander");
    const cancel = h("button", { onclick: () => m.close() }, "Annuler") as HTMLButtonElement;
    // Rien à appliquer : pas de bouton qui répond « aucune étape cochée ».
    m.foot.replaceChildren(...(sections.length ? [cancel, again, apply] : [again, h("button.primary", { onclick: () => m.close() }, "Fermer")]));

    async function doApply() {
      const todo = ordered.filter((s) => checks.get(s)?.checked && !s.problem);
      if (!todo.length) return toast("Cochez d'abord au moins une ligne dans la liste « Étapes ».", "info", 6000);
      const n = (a: OrganizeAction) => todo.filter((s) => s.action === a).length;
      const parts = [
        n("createFolder") && plural(n("createFolder"), "dossier") + " à créer",
        n("move") && plural(n("move"), "déplacement"),
        n("rename") && plural(n("rename"), "renommage"),
        n("colorFolder") && plural(n("colorFolder"), "couleur") + " de dossier",
        n("labelFiles") && plural(n("labelFiles"), "couleur") + " de photos",
      ].filter(Boolean).join(", ");
      if (!(await confirmBox("Appliquer le rangement ?", `${parts}. Rien n'est écrasé ni supprimé ; les déplacements pourront être annulés juste après.`, "Appliquer"))) return;
      if (busy) return;
      busy = true; apply.disabled = true; cancel.disabled = true; again.setAttribute("disabled", "");
      if (xBtn) xBtn.disabled = true;
      checks.forEach((c) => (c.disabled = true));
      const moves: [string, string][] = [];
      // Chemin prévu -> chemin réel (un nom déjà pris donne « nom (2) ») : les étapes suivantes suivent le vrai chemin.
      const remap: [string, string][] = [];
      const rp = (p: string) => remap.reduce((q, [a, b]) => (isInside(q, a) ? b + q.slice(a.length) : q), p);
      const failed = new Set<OrganizeStep>();
      let ok = 0, bad = 0, skipped = 0;
      for (const s of todo) {
        const st = status.get(s)!;
        const say = (msg: string) => st.parentElement?.querySelector("div")?.append(h("div.small", { style: "color:var(--red)" }, msg));
        if (deps.get(s)!.some((u) => failed.has(u))) {
          failed.add(s); skipped++;
          st.replaceChildren(h("span", { title: "Pas faite", style: "font-weight:700;color:var(--muted, #999)" }, "–"));
          say("Pas faite : elle dépend d'une étape qui a échoué.");
          continue;
        }
        const s2: OrganizeStep = { ...s, from: s.from && rp(s.from), to: s.to && rp(s.to), paths: s.action === "labelFiles" ? s.paths : s.paths.map(rp) };
        st.replaceChildren(h("div.spinner", { style: "width:14px;height:14px" }));
        let r: OrganizeResult;
        try { r = (await organizeApply(root, [s2]))[0] ?? { id: s.id, ok: false, message: "pas de réponse", moves: [] }; }
        catch (e) { r = { id: s.id, ok: false, message: String(e), moves: [] }; }
        if (s2.action === "move" && s2.to) {
          for (const [src, real] of r.moves) { const planned = join(s2.to, base(src)); if (planned !== real) remap.push([planned, real]); }
        }
        if (s2.action === "rename" && s2.from && s2.name && r.newPath) {
          const planned = join(parentOf(s2.from), s2.name.trim());
          if (planned !== r.newPath) remap.push([planned, r.newPath]);
        }
        if (r.ok && s.action === "colorFolder" && s.tone) setFolderColor(r.newPath ?? s2.to!, s.tone);
        if (r.moves.length) { moves.push(...r.moves); rekeyColors(r.moves); }
        if (r.ok) ok++; else { bad++; failed.add(s); }
        st.replaceChildren(h("span", { title: r.message, style: `font-weight:700;color:var(--${r.ok ? "green" : "red"})` }, r.ok ? "✓" : "✕"));
        if (!r.ok) say(r.message);
      }
      saveSettings();
      busy = false;
      if (xBtn) xBtn.disabled = false;
      deps0.refresh();
      const undoAll = async (fromToast = false) => {
        if (!(await confirmBox("Annuler les déplacements ?", `${plural(moves.length, "élément")} retournent à leur place d'origine. Les dossiers créés restent (vides).`, "Annuler les déplacements"))) return false;
        try {
          const n2 = await api.undoMoves(moves);
          rekeyColors([...moves].reverse().map(([a, b]) => [b, a] as [string, string]));
          moves.length = 0;
          toast(`Annulé : ${plural(n2, "élément")} remis à sa place`, "ok");
          deps0.refresh(); if (!fromToast) m.close();
          return true;
        } catch (e) { toast("Annulation incomplète : " + e, "err", 8000); deps0.refresh(); return false; }
      };
      const summary = [`${plural(ok, "étape")} faite(s)`, bad && plural(bad, "échec"), skipped && `${skipped} non faite(s)`].filter(Boolean).join(", ");
      // L'annulation reste possible depuis la notification, même une fois la fenêtre fermée.
      toast(bad || skipped ? summary : `Rangement appliqué : ${plural(ok, "étape")}`, bad || skipped ? "err" : "ok", moves.length && isTauri ? 20000 : 6000,
        moves.length && isTauri ? { label: "Annuler", run: () => { if (moves.length) void undoAll(true); } } : undefined);
      const foot: HTMLElement[] = [];
      if (moves.length && isTauri) {
        const undo = h("button", { onclick: async () => {
          undo.setAttribute("disabled", "");
          if (!(await undoAll())) undo.removeAttribute("disabled");
        } }, "Annuler les déplacements");
        foot.push(undo);
      }
      foot.push(h("button.primary", { onclick: () => m.close() }, "Fermer"));
      m.foot.replaceChildren(...foot);
    }
  }
}

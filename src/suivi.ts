// Suivi d'un projet (client ou shooting perso avec un modèle) : photos à livrer, sélection, retouche, responsable.
import { C1Summary, Category, Project } from "./api";
import { h, modal, personLabel, personPlaceholder, plural, saveSettings, settings } from "./ui";

export type Step = "selection" | "selection_part" | "retouche" | "pret" | null;

/** Où en est le projet : sélection attendue, retouche en cours, prêt à livrer. */
export function step(p: Pick<Project, "deliverCount" | "status">, c: C1Summary | null | undefined): Step {
  if (p.status === "livre" || !p.deliverCount) return null;
  const sel = c?.selected ?? 0;
  if (!sel) return "selection";
  if (sel < p.deliverCount) return "selection_part";
  const done = Math.max(c!.selExported, c!.selEdited);
  return done >= sel ? "pret" : "retouche";
}

/** « Sélection 8/8 · Retouche 5/8 », en couleur. */
export function followLine(p: Pick<Project, "deliverCount" | "status" | "assignee">, c: C1Summary | null | undefined): HTMLElement | null {
  if (!p.deliverCount && !p.assignee) return null;
  const st = step(p, c);
  const sel = c?.selected ?? 0;
  const n = p.deliverCount ?? 0;
  const parts: (HTMLElement | null)[] = [];
  if (n) {
    parts.push(h("span.fchip" + (sel >= n ? ".ok" : sel ? ".warn" : ""), sel ? `Sélection ${sel}/${n}` : `${plural(n, "photo")} à livrer · sélection attendue`));
    if (sel) {
      const done = Math.max(c!.selExported, c!.selEdited);
      parts.push(h("span.fchip" + (st === "pret" ? ".ok" : ".edit"), st === "pret" ? `✓ Retouche finie ${done}/${sel}` : `✎ Retouchées ${done}/${sel}`));
    }
  }
  if (p.assignee) parts.push(h("span.member", "👤 " + p.assignee));
  return h("div.follow", ...parts);
}

export function people(): string[] {
  const t = settings.team;
  return [...new Set([...(t.people ?? []), t.name].filter(Boolean))].sort((a, b) => a.localeCompare(b, "fr"));
}

/** Fenêtre « Suivi » : photos à livrer et responsable de la retouche. */
export function editFollowDialog(p: { name: string; deliverCount: number | null; assignee: string; client?: string; category?: Category }, c: C1Summary | null | undefined, onSave: (patch: Partial<Project>) => void) {
  const m = modal("Suivi · " + p.name);
  const who2 = personLabel(p.category).toLowerCase();
  const person = h("input", { type: "text", value: p.client ?? "", placeholder: personPlaceholder(p.category) }) as HTMLInputElement;
  const count = h("input.num", { type: "number", min: 1, max: 2000, value: p.deliverCount ?? "", placeholder: "8" }) as HTMLInputElement;
  const listId = "people-" + Math.random().toString(36).slice(2);
  const who = h("input", { type: "text", value: p.assignee, placeholder: "Nom de la personne", list: listId }) as HTMLInputElement;
  const quick = people().map((n) => h("button.small" + (n === p.assignee ? ".on" : ""), { onclick: () => { who.value = n; } }, n));
  m.body.append(
    h("label.field", h("span", personLabel(p.category)), person),
    h("label.field.inline", h("span", `Photos à livrer (choisies par le ${who2})`), count),
    h("div.row.wrap", ...[5, 8, 10, 15, 20, 30, 50].map((n) => h("button.small", { onclick: () => { count.value = String(n); } }, String(n)))),
    h("p.small.muted", c?.selected ? `Le dossier de sélection contient ${plural(c.selected, "photo")}.` : "Studio 8 Sélection compte les photos du dossier « Sélection » du projet dès qu'il existe."),
    h("label.field", h("span", "Qui s'occupe de la retouche ?"), who, h("datalist", { id: listId }, ...people().map((n) => h("option", { value: n })))),
    quick.length ? h("div.row.wrap", ...quick) : null,
  );
  m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), h("button.primary", { onclick: () => {
    const v = Math.round(+count.value);
    const a = who.value.trim();
    if (a && !settings.team.people.includes(a)) { settings.team.people.push(a); saveSettings(); }
    const patch: Partial<Project> = { deliverCount: v > 0 ? v : null, assignee: a };
    if (person.value.trim() !== (p.client ?? "")) patch.client = person.value.trim();
    onSave(patch);
    m.close();
  } }, "Enregistrer"));
  setTimeout(() => count.focus(), 0);
}

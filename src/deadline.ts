// Délai de livraison : toujours compté à partir du jour de la prise de vue.
import { Category, Project } from "./api";
import { fmtDate, h, modal, plural, settings, ymd } from "./ui";

const DAY = 86_400_000;

/** Début du compte à rebours : minuit du jour du shooting (sinon le jour de l'import). */
export function deadlineStart(p: Pick<Project, "shootDate" | "created">): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(p.shootDate ?? "");
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(p.created);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Date de livraison prévue (minuit local). */
export function dueDate(p: Pick<Project, "shootDate" | "created" | "deadlineDays">): number | null {
  if (!p.deadlineDays) return null;
  const d = new Date(deadlineStart(p));
  d.setDate(d.getDate() + p.deadlineDays);
  return d.getTime();
}

/** Jours restants (0 = aujourd'hui, négatif = en retard), null sans délai. */
export function leftDays(p: Pick<Project, "shootDate" | "created" | "deadlineDays">): number | null {
  const due = dueDate(p);
  if (due === null) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((due - today.getTime()) / DAY);
}

/** Part du délai déjà écoulée (0 à 1), pour la frise. */
export function elapsed(p: Pick<Project, "shootDate" | "created" | "deadlineDays">): number {
  if (!p.deadlineDays) return 0;
  return Math.min(1, Math.max(0, (Date.now() - deadlineStart(p)) / (p.deadlineDays * DAY)));
}

/** Fenêtre de réglage du délai : nombre de jours, ou date précise, ou sans délai. */
export function editDeadlineDialog(
  p: { name: string; category: Category; shootDate: string; created: number; deadlineDays: number | null },
  onSave: (patch: Partial<Project>) => void,
) {
  const m = modal("Délai de livraison · " + p.name);
  let shoot = /^\d{4}-\d{2}-\d{2}$/.test(p.shootDate) ? p.shootDate : ymd(new Date(p.created));
  let days: number | null = p.deadlineDays ?? (settings.deadlines[p.category] || 14);
  const shootIn = h("input", { type: "date", value: shoot }) as HTMLInputElement;
  const daysIn = h("input.num", { type: "number", min: 1, max: 730 }) as HTMLInputElement;
  const dateIn = h("input", { type: "date" }) as HTMLInputElement;
  const info = h("div.card.soft");
  const sync = () => {
    // Pendant la frappe, le champ reste tel quel : vidé, il peut recevoir un autre nombre.
    if (document.activeElement !== daysIn) daysIn.value = days ? String(days) : "";
    const q = { shootDate: shoot, created: p.created, deadlineDays: days };
    const due = dueDate(q);
    dateIn.value = due ? ymd(new Date(due)) : "";
    const left = leftDays(q);
    info.replaceChildren(days === null
      ? h("span", "Sans délai : aucun compte à rebours ni rappel.")
      : h("span", "Livraison le ", h("strong", fmtDate(due!)), " · ",
          left! < 0 ? h("span.err-text", `en retard de ${plural(-left!, "jour")}`) : left === 0 ? h("strong", "aujourd'hui") : `il reste ${plural(left!, "jour")}`));
    presets.forEach((b) => b.classList.toggle("on", +b.dataset.d! === days));
  };
  shootIn.addEventListener("change", () => { if (shootIn.value) shoot = shootIn.value; sync(); });
  daysIn.addEventListener("input", () => { const v = Math.round(+daysIn.value); if (!(v > 0)) return; days = Math.min(v, 730); sync(); });
  daysIn.addEventListener("blur", () => sync());
  dateIn.addEventListener("change", () => {
    if (!dateIn.value) return;
    const [y, mo, d] = dateIn.value.split("-").map(Number);
    const v = Math.round((new Date(y, mo - 1, d).getTime() - deadlineStart({ shootDate: shoot, created: p.created })) / DAY);
    if (v > 0) days = v;
    sync();
  });
  const presets = [[7, "1 semaine"], [10, "10 jours"], [14, "2 semaines · express"], [21, "3 semaines"], [30, "1 mois"], [45, "6 semaines"], [60, "2 mois"]].map(([d, l]) =>
    h("button.small.preset", { "data-d": String(d), onclick: () => { days = d as number; sync(); } }, l as string));
  m.body.append(
    h("p.small.muted", "Le délai court toujours à partir du jour de la prise de vue."),
    h("label.field.inline", h("span", "Jour du shooting"), shootIn),
    h("div.row.wrap.presets", ...presets),
    h("div.row.wrap",
      h("label.field.inline", h("span", "Délai"), daysIn, h("span", "jours")),
      h("label.field.inline", h("span", "ou livrer le"), dateIn)),
    info,
  );
  m.foot.append(
    h("button", { onclick: () => { days = null; sync(); } }, "Sans délai"),
    h("div.grow"),
    h("button", { onclick: () => m.close() }, "Annuler"),
    h("button.primary", { onclick: () => { onSave({ deadlineDays: days, shootDate: shoot }); m.close(); } }, "Enregistrer"),
  );
  sync();
}

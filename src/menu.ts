// Menu du clic droit : une liste d'actions, avec leurs raccourcis.
import { h, modal } from "./ui";

export type MenuItem =
  | "-"
  | { label: string; key?: string; title?: string; action: () => void; danger?: boolean; disabled?: boolean }
  | { row: HTMLElement };

let open: HTMLElement | null = null;

export function closeMenu() { open?.remove(); open = null; }

export function contextMenu(ev: MouseEvent, items: MenuItem[]) {
  ev.preventDefault(); ev.stopPropagation();
  closeMenu();
  const el = h("div.ctx", { role: "menu" });
  for (const it of items) {
    if (it === "-") { el.append(h("div.ctx-sep")); continue; }
    if ("row" in it) { el.append(h("div.ctx-row", it.row)); continue; }
    const b = h("button.ctx-item" + (it.danger ? ".danger" : ""), {
      role: "menuitem", disabled: !!it.disabled, title: it.title ?? "",
      onclick: () => { closeMenu(); it.action(); },
    }, h("span.grow", it.label), it.key ? h("kbd", it.key) : null);
    el.append(b);
  }
  document.body.append(el);
  open = el;
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(4, Math.min(ev.clientX, innerWidth - r.width - 4)) + "px";
  el.style.top = Math.max(4, Math.min(ev.clientY, innerHeight - r.height - 4)) + "px";
  (el.querySelector("button:not([disabled])") as HTMLElement | null)?.focus();
}

/** Bouton « Plus » : les actions moins courantes, avec leur nom. `items` reçoit l'endroit du bouton, pour un menu suivant. */
export const boutonPlus = (items: (ev: MouseEvent) => MenuItem[]) => h("button", { title: "Toutes les autres actions", onclick: (e: MouseEvent) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect(), ev = new MouseEvent("click", { clientX: r.left, clientY: r.bottom + 4 }); contextMenu(ev, items(ev));
} }, "Plus ▾");

/** Un clic à côté, ou Échap, referme aussi les volets « Affichage ». */
const replier = (sauf?: Node) => document.querySelectorAll<HTMLDetailsElement>("details.more[open]").forEach((d) => { if (!sauf || !d.contains(sauf)) d.open = false; });
addEventListener("mousedown", (e) => { if (open && !open.contains(e.target as Node)) closeMenu(); replier(e.target as Node); }, true);
addEventListener("keydown", (e) => {
  if (!open) { if (e.key === "Escape" && document.querySelector("details.more[open]")) { e.preventDefault(); e.stopPropagation(); replier(); } return; }
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeMenu(); return; }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault(); e.stopPropagation();
    const bs = [...open.querySelectorAll<HTMLElement>("button:not([disabled])")];
    const i = bs.indexOf(document.activeElement as HTMLElement);
    bs[(i + (e.key === "ArrowDown" ? 1 : -1) + bs.length) % bs.length]?.focus();
  }
}, true);
addEventListener("blur", closeMenu);
addEventListener("resize", closeMenu);

/** Petite fenêtre « nom » (renommer, nouveau dossier). Renvoie null si annulé. */
export function askName(title: string, value: string, okLabel = "OK", known: string[] = []): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const end = (v: string | null) => { if (!done) { done = true; resolve(v); m.close(); } };
    const m = modal(title, { onClose: () => { if (!done) { done = true; resolve(null); } } });
    const input = h("input", { type: "text", value, spellcheck: false, ...(known.length ? { list: "ask-known" } : {}) }) as HTMLInputElement;
    const err = h("p.err-text.small");
    const ok = () => {
      const v = input.value.trim();
      if (!v) { err.textContent = "Le nom ne peut pas être vide."; return; }
      if (/[\\/:*?"<>|]/.test(v)) { err.textContent = "Caractères interdits : \\ / : * ? \" < > |"; return; }
      end(v);
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ok(); } });
    m.body.append(input, h("datalist", { id: "ask-known" }, ...known.map((n) => h("option", { value: n }))), err);
    m.foot.append(h("div.grow"), h("button", { onclick: () => end(null) }, "Annuler"), h("button.primary", { onclick: ok }, okLabel));
    requestAnimationFrame(() => {
      input.focus();
      const dot = value.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 && !value.endsWith(".") ? dot : value.length);
    });
  });
}

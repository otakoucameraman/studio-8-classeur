// Menu du clic droit : une liste d'actions, avec leurs raccourcis.
import { reveal } from "./api";
import { h, modal, toast } from "./ui";

export type MenuItem =
  | "-"
  | { label: string; key?: string; title?: string; action: () => void; danger?: boolean; disabled?: boolean }
  | { row: HTMLElement };

let open: HTMLElement | null = null, place = [0, 0];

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
  // Menu ouvert par un bouton rangé dans « Plus d'options » (lui-même caché) : à la place du menu d'avant.
  if (ev.clientX || ev.clientY > 4) place = [ev.clientX, ev.clientY];
  el.style.left = Math.max(4, Math.min(place[0], innerWidth - r.width - 4)) + "px";
  el.style.top = Math.max(4, Math.min(place[1], innerHeight - r.height - 4)) + "px";
  (el.querySelector("button:not([disabled])") as HTMLElement | null)?.focus();
}

/** Clic droit sur tout ce qui a un dossier sur le disque : l'ouvrir, le trouver, copier son adresse. */
export const lieuItems = (path: string): MenuItem[] => [
  { label: "Ouvrir dans Trier", action: () => void window.dispatchEvent(new CustomEvent("planche:open", { detail: path })) },
  { label: navigator.userAgent.includes("Windows") ? "Montrer dans l'Explorateur" : "Montrer dans le Finder", action: () => void reveal(path).catch((e) => toast("Dossier introuvable : " + e, "err", 6000)) },
  { label: "Copier l'adresse du dossier", action: () => void navigator.clipboard.writeText(path).then(() => toast("Adresse copiée", "ok")) },
];

/** Affichage simple : ce qui porte la classe « av » (avancé) est caché par style.css. Le voici en lignes de menu, avec
 *  son nom, dans l'ordre de l'écran ; `data-g` : titre du groupe, `data-nom` : nom à montrer. Rien ne peut donc se perdre. */
export function ranges(zone: Element | null): MenuItem[] {
  const out: MenuItem[] = []; let groupe = "";
  const lettres = (t?: string | null) => /\p{L}{2}/u.test(t ?? "") ? t!.trim() : "";
  for (const av of zone?.querySelectorAll<HTMLElement>(".av") ?? []) {
    if (av.hidden || av.closest(".zone") !== zone || av.parentElement!.closest(".av") || getComputedStyle(av).display !== "none") continue;
    const l: MenuItem[] = [];
    for (const el of av.matches("button,select,input,label") ? [av] : av.querySelectorAll<HTMLElement>("button,select,input:not(label input),label.check,.drive-chip")) {
      if (el.hidden || el.style.display === "none") continue;
      const tip = el.title.replace(/ \([^)]*\)$/, ""), nom = el.dataset.nom ?? (lettres(el.textContent) || tip);
      if (el instanceof HTMLSelectElement || el instanceof HTMLInputElement) {
        const c = el.cloneNode(true) as typeof el, dire = (t: string) => () => { el.value = c.value; el.dispatchEvent(new Event(t)); };
        c.className = ""; c.value = el.value; c.oninput = dire("input"); c.onchange = dire("change");
        l.push({ row: h("label.ctx-champ", h("span.grow", el.dataset.nom ?? tip), c) });
      } else {
        const coche = el.querySelector("input"), on = coche?.checked || el.classList.contains("on");
        l.push({ label: (on ? "✓ " : "") + nom, title: el.title, danger: el.classList.contains("danger"), disabled: (el as HTMLButtonElement).disabled, action: () => (coche ?? el).click() });
      }
    }
    const g = av.dataset.g ?? groupe; if (l.length && g !== groupe) { groupe = g; out.push({ row: h("b.ctx-titre", g) }); }
    out.push(...l);
  }
  return out;
}

/** Bouton « Plus » : les actions moins courantes, avec leur nom. `items` reçoit l'endroit du bouton, pour un menu suivant.
 *  En affichage simple il s'appelle « Plus d'options » et reprend aussi les boutons cachés de sa zone (« .zone »). */
export const boutonPlus = (items: (ev: MouseEvent) => MenuItem[] = () => [], classe = "", nom = "Plus d'options") => h("button" + classe, { title: "Toutes les autres actions", onclick: (e: MouseEvent) => {
  const b = e.currentTarget as HTMLElement, r = b.getBoundingClientRect(), ev = new MouseEvent("click", { clientX: r.left, clientY: r.bottom + 4 }), l = items(ev), caches = ranges(b.closest(".zone"));
  contextMenu(ev, l.length && caches.length ? [...l, "-", ...caches] : [...l, ...caches]);
} }, h("span.si", nom + " ▾"), h("span.co", "Plus ▾"));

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

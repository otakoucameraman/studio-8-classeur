// Album de livraison : l'aperçu avant l'envoi, avec la vraie page du client, et un dessin différent pour chaque album,
// choisi par Claude d'après les photos ou tiré au sort ici.
import type { Film } from "./films";
import page from "../cloud/album.html?raw";
import { api, Design, Entry, fileUrl, Style } from "./api";
import { FCFA_PER_USD } from "./diskorg";
import { h, modal, toast } from "./ui";

const FONTS = import.meta.glob<string>("../cloud/fonts/*.woff2", { eager: true, query: "?url", import: "default" });
/** Les noms des deux premières polices en ligne ne sont pas ceux de leurs fichiers. */
const FILE: Record<string, string> = { droit: "bodoni", italique: "bodoni-italique" };
const PAGE = page.replace(/\/font\/([\w-]+)\.woff2/g, (_, f: string) => new URL(FONTS[`../cloud/fonts/${FILE[f] ?? f}.woff2`], location.href).href);

/** Un album déjà fait : ce qu'il faut pour ne pas le refaire. */
export interface Trace { seed: string; idee: string; style: Partial<Style>; sujets: string[] }
/** Les choix possibles, lus dans la page elle-même. */
const LINE = (n: string) => new RegExp(`^const ${n} = (\\{.*\\});$`, "m").exec(page)![1];
const CHOICE = JSON.parse(LINE("CHOICE").replace(/(\w+): /g, '"$1": ')) as Record<string, (string | number)[]>;
const TYPES = [...LINE("TYPE").matchAll(/([A-Z][A-Za-z ]+)"?: \[/g)].map((m) => m[1]);
const pick = <T,>(l: T[], not: (x: T) => boolean): T => { const r = l.filter((x) => !not(x)), a = r.length ? r : l; return a[Math.floor(Math.random() * a.length)]; };

/** Un style complet qu'aucun album passé n'a (`past`, du plus récent au plus ancien). `want` : les choix de Claude, gardés s'ils sont bons ;
 *  ce qu'on voit d'abord (lettres, fond, forme) ne revient jamais ensemble. `asked` : le photographe a demandé ce changement, il passe avant tout. */
export function unique(want: Partial<Style>, past: Trace[], name: string, theme: string, asked = false): Style {
  const last = past[0]?.style, recent = past.slice(0, 3).map((p) => p.style.lettres), all: Record<string, (string | number)[]> = { ...CHOICE,
    lettres: TYPES.filter((t) => (t === "Fredoka" ? theme === "naissance" || theme === "anniversaire" : t !== "Pinyon" || name.length < 9)) };
  const draw = (k: string) => pick(all[k], (x) => (k === "lettres" ? recent.includes(x as string) : x === last?.[k as "fond"]));
  const s = Object.fromEntries(Object.keys(all).map((k) => { const v = want[k as "fond"]; return [k, v && all[k].includes(v) ? v : draw(k)]; })) as unknown as Style;
  const again = () => s.lettres === last?.lettres || past.some((p) => p.style.lettres === s.lettres && p.style.fond === s.fond && p.style.forme === s.forme);
  for (let i = 0; !asked && i < 300 && again(); i++) { s.lettres = draw("lettres") as string; if (i > 20) { s.fond = draw("fond") as string; s.forme = draw("forme") as string; } }
  s.motifs = sound(want.motifs ?? []);
  return s;
}
/** Les dessins qui tiennent dans leur cadre de 24 sur 24, mesurés pour de vrai ; à moins de trois, la page prend les siens. */
function sound(l: Style["motifs"]): Style["motifs"] {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("style", "position:absolute;visibility:hidden"); document.body.append(svg);
  const ok = l.filter((m) => { const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", m.d); svg.append(p); const b = p.getBBox(); return b.x >= -1 && b.y >= -1 && b.x + b.width <= 25 && b.y + b.height <= 25 && Math.max(b.width, b.height) >= 8; });
  svg.remove(); return ok.length > 2 ? ok : [];
}
const free = (style: Style): Design => ({ concept: "", message: "", thanks: "", seed: Math.random().toString(36).slice(2) + Date.now().toString(36), style, motif: [], rows: [], css: "" });
export const trace = (d: Design): Trace => ({ seed: d.seed, idee: d.concept, style: { ...d.style, motifs: undefined }, sujets: (d.style.motifs ?? []).map((m) => m.nom) });
const told = (p: Trace) => `${p.idee || "(sans idée écrite)"} Lettres ${p.style.lettres}, fond ${p.style.fond}, teinte ${p.style.teinte}, forme ${p.style.forme}, lever ${p.style.lever}, ruban ${p.style.ruban}, arrivée ${p.style.arrivee}, toucher ${p.style.toucher}, fin ${p.style.fin}, semis ${p.style.semis}.${p.sujets.length ? ` Dessins : ${p.sujets.join(", ")}.` : ""}`;

export interface Album { client: string; date: string; studio: string; message: string; thanks: string; theme: string; days: number; locked: boolean; signed: boolean; due: number; wave: string; phone: string }
export interface Look {
  photos: Entry[];
  films: Film[];
  album: () => Album;
  /** Claude choisit le dessin ; sinon il est tiré au sort. */
  claude: boolean;
  design: Design | null;
  /** Mots écrits par le photographe : Claude les garde. */
  own: { message: string; thanks: string };
  occasion: string;
  /** Les albums déjà faits, du plus récent au plus ancien. */
  past: Trace[];
  key: string;
  /** Nouveau dessin : ses mots vont dans le formulaire. */
  drawn: (d: Design) => void;
  go: string;
  send: (d: Design) => void;
}
interface Defect { t: string; grave: boolean }

/** La page telle que le client la verra, dans un cadre à la taille d'un vrai écran. */
async function show(box: HTMLElement, w: number, tall: number, zoom: number, o: Look, sizes: Map<string, [number, number]>, design: Design): Promise<Defect[]> {
  const a = o.album(), key = Math.random().toString(36).slice(2);
  const photos = o.photos.map((e, i) => { const [pw, ph] = sizes.get(e.path) ?? [3, 2]; return { n: String(i), w: pw, h: ph, s: e.size, c: 0 }; });
  const videos = o.films.map((x, i) => ({ n: `v${i}.mp4`, t: x.e.name, w: x.w, h: x.h, d: x.d, s: x.e.size, see: true }));
  const data = { key, img: Object.fromEntries([...o.photos.map((e, i) => [String(i), fileUrl("preview", e.path, e.mtime)]), ...o.films.map((x, i) => [`v${i}.mp4`, x.url])]), film: Object.fromEntries(o.films.map((x, i) => [`v${i}.mp4`, fileUrl("media", x.e.path)])),
    album: { kind: "album", title: a.client, client: a.client, date: a.date, studio: a.studio, message: a.message, thanks: a.thanks, theme: a.theme, design: design.css ? structuredClone(design) : null, style: design.style, seed: design.seed, photos, videos, expires: 0, until: a.days && !a.locked ? Date.now() + a.days * 86_400_000 : 0, hd: !a.locked, locked: a.locked, signed: a.signed, due: a.locked ? a.due : 0, wave: a.wave, phone: a.phone, keep: false } };
  const f = h("iframe", { title: w < 600 ? "Aperçu sur téléphone" : "Aperçu sur ordinateur", style: `width:${w}px;height:${tall}px;transform:scale(${zoom})` }) as HTMLIFrameElement;
  f.srcdoc = PAGE.replace("<head>", () => `<head><script>window.S8=${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`);
  const seen = new Promise<Defect[]>((done) => {
    const off = (r: Defect[]) => { removeEventListener("message", on); clearTimeout(t); done(r); };
    const on = (e: MessageEvent) => { if (e.source === f.contentWindow && e.data?.album === key) off(e.data.defects as Defect[]); };
    const t = setTimeout(() => off([]), 15000); addEventListener("message", on);
  });
  box.style.width = w * zoom + "px"; box.style.height = tall * zoom + "px"; box.replaceChildren(f);
  return seen;
}

const measure = async (l: Entry[]) => new Map(await Promise.all(l.map((e) => new Promise<[string, [number, number]]>((done) => {
  const im = new Image(), end = () => done([e.path, im.naturalWidth ? [im.naturalWidth, im.naturalHeight] : [3, 2]]);
  im.onload = im.onerror = end; im.src = fileUrl("thumb", e.path, e.mtime);
}))));

/** « Voir l'album » : la page sur ordinateur et sur téléphone, avant de créer le lien. */
export function preview(o: Look) {
  const m = modal("Voici l'album", { wide: true }), pc = h("div.art-f"), tel = h("div.art-f.tel"), state = h("div.art-state.muted", { role: "status" }), idea = h("p.art-idea");
  const wish = h("input", { type: "text", placeholder: "Ex. plus de couleur, un fond clair, des dessins de fleurs…", onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); void draw(wish.value); } } }) as HTMLInputElement;
  const again = h("button", { onclick: () => void (o.claude ? draw("", true) : other()) }, "Un autre dessin"), ask = h("button", { onclick: () => { if (wish.value.trim()) void draw(wish.value); else wish.focus(); } }, "Demander");
  const send = h("button.primary", { onclick: () => { m.close(); o.send(design); } }, o.go) as HTMLButtonElement;
  // Un autre dessin ne reprend ni un album passé, ni un dessin déjà montré ici.
  const seen: Trace[] = [], past = () => [...seen, ...o.past.filter((p) => p.seed !== design.seed)];
  const make = (d: Partial<Design>, asked = false): Design => { const a = o.album(); return { ...free(unique(d.style ?? {}, past(), a.client, a.theme, asked)), ...(d.concept ? { concept: d.concept, message: d.message!, thanks: d.thanks! } : {}) }; };
  let design = o.design ?? { seed: "" } as Design, usd = 0, busy = false;
  if (!o.design) { design = make({}); if (!o.claude) o.drawn(design); }
  const zoom = Math.min(0.58, (m.body.clientWidth - 58) / 1670, (innerHeight - 380) / 800);
  const sizes = measure(o.photos);
  const paint = async (d: Design) => { const s = await sizes; return (await Promise.all([show(pc, 1280, 800, zoom, o, s, d), show(tel, 390, 800, zoom, o, s, d)])).flat(); };
  const lock = (on: boolean, t = "") => { busy = on; send.disabled = on; for (const b of [again, ask]) (b as HTMLButtonElement).disabled = on; state.replaceChildren(...(on ? [h("span.dv-spin"), t] : [t])); };
  const ready = () => { idea.textContent = design.concept; again.textContent = o.claude && !design.concept ? "Demander à Claude" : "Un autre dessin"; lock(false, usd ? `Dessiné par Claude pour environ ${Math.max(10, Math.round((usd * FCFA_PER_USD) / 10) * 10)} FCFA.` : ""); };
  /** Montre ce dessin ; s'il a un défaut sur un des deux écrans, d'autres lettres sont essayées une fois. */
  const settle = async (d: Design, asked = false) => {
    const bad = await paint(d); if (!bad.length || asked || !m.body.isConnected) return d;
    const two = { ...d, style: unique({ ...d.style, lettres: "" }, [trace(d), ...past()], o.album().client, o.album().theme) };
    if (score(await paint(two)) < score(bad)) return two;
    await paint(d); return d;
  };
  const other = async () => { if (busy) return; lock(true); seen.unshift(trace(design)); design = await settle(make({})); if (!m.body.isConnected) return; o.drawn(design); ready(); };
  const draw = async (want: string, fresh = false) => {
    if (busy) return;
    want = want.trim(); lock(true, want ? "Claude change l'album…" : "Claude regarde les photos et invente l'album. Cela peut prendre une ou deux minutes.");
    if (fresh && design.concept) seen.unshift(trace(design));
    const a = o.album();
    try {
      const r = await api.albumDesign(o.key, { photos: o.photos.map((e) => e.path), occasion: o.occasion, client: a.client, date: a.date, studio: a.studio, message: o.own.message, thanks: o.own.thanks,
        past: past().slice(0, 8).map(told), wish: want, previous: want && design.concept ? design : null }); usd += r.usd;
      if (!m.body.isConnected) return;
      const same = want && design.concept ? design : null; // le même album, changé : ce que Claude ne dit pas reste comme avant
      const style = Object.fromEntries(Object.entries({ ...same?.style, ...r.design.style }).map(([k, v]) => [k, (Array.isArray(v) ? v.length : v) ? v : same?.style[k as "fond"]])) as Partial<Style>;
      const next = make({ ...r.design, style, concept: r.design.concept || "Un album dessiné d'après vos photos." }, !!want);
      if (same) next.seed = same.seed;
      design = await settle(next, !!want); wish.value = "";
      o.drawn(design); ready();
    } catch (e) {
      if (!m.body.isConnected) return;
      toast("Dessin non fait : " + e, "err", 10000); ready();
      if (!design.concept) state.textContent = "Voici un album tiré au sort. Vous pouvez l'envoyer comme ça, ou redemander à Claude.";
    }
  };
  m.body.append(h("div.art-stage", pc, tel), idea, state, h("div.row.art-ask", h("div.grow", o.claude ? wish : ""), o.claude ? ask : null, again),
    h("p.small.muted", "C'est la vraie page : faites défiler dans les deux écrans. Rien n'est encore en ligne.", o.album().signed ? " Le client verra en plus votre filigrane sur chaque photo." : ""));
  m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Retour"), send);
  if (o.claude && !o.design) { void paint(design); void draw(""); } else void paint(design).then(ready);
}
const score = (l: Defect[]) => l.reduce((n, x) => n + (x.grave ? 10 : 1), 0);

// Album de livraison : l'aperçu avant l'envoi, avec la vraie page du client, et le dessin fait par Claude pour chaque album.
import page from "../cloud/album.html?raw";
import { api, Design, Entry, fileUrl } from "./api";
import { FCFA_PER_USD } from "./diskorg";
import { h, modal, toast } from "./ui";

const FONTS = import.meta.glob<string>("../cloud/fonts/*.woff2", { eager: true, query: "?url", import: "default" });
/** Les noms des deux premières polices en ligne ne sont pas ceux de leurs fichiers. */
const FILE: Record<string, string> = { droit: "bodoni", italique: "bodoni-italique" };
const PAGE = page.replace(/\/font\/([\w-]+)\.woff2/g, (_, f: string) => new URL(FONTS[`../cloud/fonts/${FILE[f] ?? f}.woff2`], location.href).href);

export interface Album { client: string; date: string; studio: string; message: string; thanks: string; theme: string; days: number; locked: boolean; signed: boolean; due: number; wave: string; phone: string }
export interface Look {
  photos: Entry[];
  album: () => Album;
  /** Claude dessine cet album ; sinon la page simple. */
  claude: boolean;
  design: Design | null;
  /** Mots écrits par le photographe : Claude les garde. */
  own: { message: string; thanks: string };
  occasion: string;
  past: string[];
  key: string;
  /** Nouveau dessin : ses mots vont dans le formulaire. */
  drawn: (d: Design) => void;
  go: string;
  send: (d: Design | null) => void;
}
interface Defect { t: string; grave: boolean }

/** La page telle que le client la verra, dans un cadre à la taille d'un vrai écran. */
async function show(box: HTMLElement, w: number, tall: number, zoom: number, o: Look, sizes: Map<string, [number, number]>, design: Design | null): Promise<Defect[]> {
  const a = o.album(), key = Math.random().toString(36).slice(2);
  const photos = o.photos.map((e, i) => { const [pw, ph] = sizes.get(e.path) ?? [3, 2]; return { n: String(i), w: pw, h: ph, s: e.size, c: 0 }; });
  const data = { key, img: Object.fromEntries(o.photos.map((e, i) => [String(i), fileUrl("preview", e.path, e.mtime)])),
    album: { kind: "album", title: a.client, client: a.client, date: a.date, studio: a.studio, message: a.message, thanks: a.thanks, theme: a.theme, design: design && structuredClone(design), photos, expires: 0, until: a.days && !a.locked ? Date.now() + a.days * 86_400_000 : 0, hd: !a.locked, locked: a.locked, signed: a.signed, due: a.locked ? a.due : 0, wave: a.wave, phone: a.phone, keep: false } };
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
  const wish = h("input", { type: "text", placeholder: "Ex. plus de couleur, plus sobre, un fond clair…", onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); void draw(wish.value); } } }) as HTMLInputElement;
  const again = h("button", { onclick: () => void draw("", true) }, "Un autre dessin"), ask = h("button", { onclick: () => { if (wish.value.trim()) void draw(wish.value); else wish.focus(); } }, "Demander");
  const send = h("button.primary", { onclick: () => { m.close(); o.send(o.claude ? design : null); } }, o.go) as HTMLButtonElement;
  let design = o.design, usd = 0, busy = false;
  const zoom = Math.min(0.58, (m.body.clientWidth - 58) / 1670, (innerHeight - 380) / 800);
  const sizes = measure(o.photos);
  const paint = async (d: Design | null) => { const s = await sizes; return (await Promise.all([show(pc, 1280, 800, zoom, o, s, d), show(tel, 390, 800, zoom, o, s, d)])).map((l, i) => l.map((x) => ({ ...x, t: `${i ? "Sur téléphone (390 px)" : "Sur ordinateur (1280 px)"} : ${x.t}` }))).flat(); };
  const lock = (on: boolean, t = "") => { busy = on; send.disabled = on; for (const b of [again, ask]) (b as HTMLButtonElement).disabled = on; state.replaceChildren(...(on ? [h("span.dv-spin"), t] : [t])); };
  const ready = () => { idea.textContent = o.claude && design ? design.concept : ""; again.textContent = design ? "Un autre dessin" : "Demander à Claude"; lock(false, usd ? `Dessiné par Claude pour environ ${Math.max(10, Math.round((usd * FCFA_PER_USD) / 10) * 10)} FCFA.` : ""); };
  const draw = async (want: string, fresh = false) => {
    if (busy) return;
    lock(true, design && !fresh ? "Claude change l'album…" : "Claude regarde les photos et dessine l'album. Cela prend une à trois minutes.");
    const a = o.album(), base = { photos: o.photos.map((e) => e.path), occasion: o.occasion, client: a.client, date: a.date, studio: a.studio, message: o.own.message, thanks: o.own.thanks,
      past: [...o.past, ...(fresh && design ? [design.concept] : [])] };
    try {
      let r = await api.albumDesign(o.key, { ...base, wish: want.trim(), previous: fresh ? null : design, defects: [] }); usd += r.usd;
      if (!m.body.isConnected) return;
      o.drawn(r.design); let bad = await paint(r.design);
      if (bad.length && m.body.isConnected) { // une seule reprise, avec les défauts mesurés sur la page
        lock(true, "Claude corrige les derniers détails…");
        const two = await api.albumDesign(o.key, { ...base, wish: want.trim(), previous: r.design, defects: bad.slice(0, 40).map((x) => x.t) }).catch(() => null);
        if (two && m.body.isConnected) { usd += two.usd; const left = await paint(two.design); if (score(left) <= score(bad)) { r = two; bad = left; o.drawn(two.design); } else await paint(r.design); }
      }
      if (bad.some((x) => x.grave)) throw "le dessin cachait une partie de l'album. Demandez-en un autre.";
      design = r.design; wish.value = ""; ready();
    } catch (e) {
      if (!m.body.isConnected) return;
      toast("Dessin non fait : " + e, "err", 10000); await paint(design); ready();
      if (!design) state.textContent = "Voici l'album simple. Vous pouvez l'envoyer comme ça, ou redemander à Claude.";
    }
  };
  m.body.append(h("div.art-stage", pc, tel), idea, state, ...(o.claude ? [h("div.row.art-ask", h("div.grow", wish), ask, again)] : []),
    h("p.small.muted", "C'est la vraie page : faites défiler dans les deux écrans. Rien n'est encore en ligne.", o.album().signed ? " Le client verra en plus votre filigrane sur chaque photo." : ""));
  m.foot.append(h("div.grow"), h("button", { onclick: () => m.close() }, "Retour"), send);
  if (o.claude && !design) { void paint(null); void draw(""); } else void paint(design).then(ready);
}
const score = (l: Defect[]) => l.reduce((n, x) => n + (x.grave ? 10 : 1), 0);

// Développer : échanges avec le moteur (Rust). Hors application (démo, essais), l'image vient d'une adresse web.
import { fileUrl, isTauri } from "../api";
import type { Heal, IaRef } from "./types";

export interface Head { w: number; h: number; fullW: number; fullH: number; raw: boolean; gain: number; note: string; iaNote?: string }
/** Une retouche IA rangée à côté de la photo (sans ses images). */
export interface IaEntry { id: string; label: string; tool: string; model: string; size: string; reg: string; shift: [number, number, number]; t: number }
export interface IaRun { path: string; key: string; model: string; size: string; prompt: string; mask: string | null; strict: boolean; grow: number; ev: number; prior: IaRef[]; tool: string; label: string }
export interface IaOut { id: string; reg: string; shift: [number, number, number]; usage: [number, number, number]; text: string }
export interface Pixels { head: Head; px: Uint16Array }

const invoke = async <T>(cmd: string, args?: unknown, opts?: unknown): Promise<T> =>
  (await import("@tauri-apps/api/core")).invoke<T>(cmd, args as Record<string, unknown>, opts as undefined);

function unpack(b: ArrayBuffer): Pixels {
  const n = new DataView(b).getUint32(0, true);
  return { head: JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, n))), px: new Uint16Array(b, 4 + n) };
}

const plain = (heals: Heal[]) => heals.map(({ pts, r, dx, dy, soft, op, rim }) => ({ pts, r, dx, dy, soft, op, rim }));

// ---------- demi-précision ----------

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
export function toHalf(v: number): number {
  f32[0] = v; const x = u32[0], s = (x >>> 16) & 0x8000; let e = ((x >>> 23) & 0xff) - 112; const m = x & 0x7fffff;
  if (e >= 31) return s | 0x7bff;
  if (e <= 0) { if (e < -10) return s; return s | ((m | 0x800000) >> (14 - e)); }
  return s | (e << 10) | (m >> 13);
}
let half: Float32Array | null = null;
export function halfTable(): Float32Array {
  if (half) return half;
  half = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) {
    const s = i & 0x8000 ? -1 : 1, e = (i >> 10) & 31, m = i & 1023;
    half[i] = e === 0 ? s * m * 2 ** -24 : e === 31 ? 0 : s * (1 + m / 1024) * 2 ** (e - 15);
  }
  return half;
}

// ---------- démo ----------

const demoFull = new Map<string, HTMLCanvasElement>();
async function demo(path: string): Promise<HTMLCanvasElement> {
  const had = demoFull.get(path); if (had) return had;
  const im = new Image(); im.src = (window as unknown as { __s8photo?: string }).__s8photo ?? fileUrl("full", path); await im.decode();
  const c = document.createElement("canvas"); c.width = im.naturalWidth || 600; c.height = im.naturalHeight || 400;
  c.getContext("2d", { willReadFrequently: true })!.drawImage(im, 0, 0, c.width, c.height);
  demoFull.set(path, c); return c;
}
function demoCut(c: HTMLCanvasElement, x: number, y: number, w: number, h: number): Pixels {
  const d = c.getContext("2d")!.getImageData(x, y, w, h).data, px = new Uint16Array(w * h * 3), t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) { const v = i / 255; t[i] = toHalf(v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); }
  for (let i = 0, k = 0; i < d.length; i += 4) { px[k++] = t[d[i]]; px[k++] = t[d[i + 1]]; px[k++] = t[d[i + 2]]; }
  return { head: { w, h, fullW: c.width, fullH: c.height, raw: false, gain: 1, note: "" }, px };
}
interface DemoWin { __s8ia?: Record<string, IaEntry[]>; __s8iaLast?: unknown; __s8bin?: string; __s8out?: unknown; __s8saved?: Record<string, unknown>; __s8sheet?: { w: number; h: number; deep: boolean; data: Uint8Array } }
const dw = window as unknown as DemoWin;

export const io = {
  async open(path: string, edge: number, ia: IaRef[] = []): Promise<Pixels> {
    if (isTauri) return unpack(await invoke<ArrayBuffer>("develop_open", { path, edge, ia }));
    if (dw.__s8bin) return unpack(await (await fetch(dw.__s8bin)).arrayBuffer());
    const c = await demo(path), k = Math.min(1, edge / Math.max(c.width, c.height));
    if (k >= 1) return demoCut(c, 0, 0, c.width, c.height);
    const s = document.createElement("canvas"); s.width = Math.round(c.width * k); s.height = Math.round(c.height * k);
    s.getContext("2d")!.drawImage(c, 0, 0, s.width, s.height);
    const r = demoCut(s, 0, 0, s.width, s.height); r.head.fullW = c.width; r.head.fullH = c.height; return r;
  },
  async region(path: string, x: number, y: number, w: number, h: number, heals: Heal[], ia: IaRef[] = []): Promise<{ x: number; y: number; w: number; h: number; px: Uint16Array }> {
    if (isTauri) { const r = unpack(await invoke<ArrayBuffer>("develop_region", { path, x, y, w, h, heals: plain(heals), ia })); return { ...(r.head as unknown as { x: number; y: number; w: number; h: number }), px: r.px }; }
    const c = await demo(path); w = Math.min(w, c.width - x); h = Math.min(h, c.height - y);
    return { x, y, w, h, px: demoCut(c, x, y, w, h).px };
  },
  /** Envoie une zone à l'IA ; le résultat est rangé à côté de la photo. Hors de l'application : démonstration sans effet. */
  async iaRun(req: IaRun): Promise<IaOut> {
    if (isTauri) return invoke<IaOut>("ia_run", { req });
    await new Promise((r) => setTimeout(r, 300)); const id = Math.random().toString(16).slice(2, 10);
    (dw.__s8ia ??= {})[req.path] = [...(dw.__s8ia[req.path] ?? []), { id, label: req.label, tool: req.tool, model: req.model, size: req.size, reg: "complet", shift: [0, 0, 0], t: Math.floor(Date.now() / 1000) }];
    dw.__s8iaLast = { ...req, key: req.key ? "•" : "" };
    return { id, reg: "complet", shift: [0, 0, 0], usage: [0, 0, 0], text: "Démonstration" };
  },
  async iaList(path: string): Promise<IaEntry[]> { return isTauri ? invoke<IaEntry[]>("ia_list", { path }) : dw.__s8ia?.[path] ?? []; },
  async iaRemove(path: string, ids: string[]): Promise<void> {
    if (isTauri) return invoke("ia_remove", { path, ids });
    if (dw.__s8ia?.[path]) dw.__s8ia[path] = dw.__s8ia[path].filter((e) => !ids.includes(e.id));
  },
  async load(path: string): Promise<unknown> { return isTauri ? invoke("develop_load", { path }) : dw.__s8saved?.[path] ?? null; },
  async save(path: string, value: unknown): Promise<void> {
    if (isTauri) return invoke("develop_save", { path, value });
    dw.__s8saved = { ...dw.__s8saved, [path]: JSON.parse(JSON.stringify(value)) };
  },
  async sheet(w: number, h: number, deep: boolean): Promise<number> {
    if (isTauri) return invoke("develop_sheet", { w, h, deep });
    dw.__s8sheet = { w, h, deep, data: new Uint8Array(w * h * (deep ? 6 : 3)) }; return 1;
  },
  async put(id: number, x: number, y: number, w: number, h: number, b: Uint8Array): Promise<void> {
    if (isTauri) return invoke("develop_put", b, { headers: { pos: [id, x, y, w, h].join(",") } });
    const s = dw.__s8sheet!, n = s.deep ? 6 : 3;
    for (let r = 0; r < h; r++) s.data.set(b.subarray(r * w * n, (r + 1) * w * n), ((y + r) * s.w + x) * n);
  },
  async finish(id: number, opts: Record<string, unknown>): Promise<string> {
    if (isTauri) return invoke("develop_finish", { id, opts });
    dw.__s8out = opts; return `${opts.dest}/${opts.name}.${opts.format === "tiff" ? "tif" : "jpg"}`;
  },
  async model(name: string): Promise<Uint8Array> {
    if (isTauri) return new Uint8Array(await invoke<ArrayBuffer>("develop_model", { name }));
    const r = await fetch(`/__ia/${name}`); if (!r.ok) throw new Error("outil de reconnaissance absent dans la démo"); return new Uint8Array(await r.arrayBuffer());
  },
};

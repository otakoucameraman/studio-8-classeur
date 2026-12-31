// Ce que Looks appelle : les masques d'une photo (`zone`) et ceux d'une vidéo (`suivre`), avec les modèles gardés par l'application.
import { looksModel } from "../looks";
import { modelsFrom } from "./ia";
import { follow, type Follow, type Zones } from "./suivi";
import { visages, type Demande, type Visages } from "../visage/suivi";
import { rendre } from "../visage/rendu";

modelsFrom(looksModel);
export { teintes, zone } from "./index";

let worker: Worker | null = null, broken = false, n = 0;
const wait = new Map<number, { ok: (r: never) => void; no: (e: Error) => void }>();
function thread(): Worker {
  if (worker) return worker; const w = (worker = new Worker(new URL("./fil.ts", import.meta.url), { type: "module" }));
  w.onmessage = (e: MessageEvent<{ id: number; r?: never; e?: string; model?: string }>) => {
    const m = e.data; if (m.model) { const model = m.model; looksModel(model).then((b) => w.postMessage({ model, b }, [b.buffer as ArrayBuffer]), (x) => w.postMessage({ model, e: String((x as Error)?.message ?? x) })); return; }
    const p = wait.get(m.id); wait.delete(m.id); if (m.r) p?.ok(m.r); else p?.no(new Error(m.e));
  };
  w.onerror = (e) => { e.preventDefault(); const L = [...wait.values()]; wait.clear(); worker = null; w.terminate(); for (const p of L) p.no(new Error(e.message || "fil arrêté")); };
  return w;
}
/** Au fil à part ; si le calcul n'y marche pas sur cet ordinateur, il se fait ici, plus lentement. */
async function ailleurs<R>(m: object, ici: (seul: boolean) => Promise<R>): Promise<R> {
  if (!broken) try { return await new Promise<R>((ok, no) => { const w = thread(), id = ++n; wait.set(id, { ok, no }); w.postMessage({ id, ...m }); }); } catch (e) { const r = await ici(true); console.warn("masques vidéo : calcul sur le fil principal", e); broken = true; worker?.terminate(); worker = null; return r; }
  return ici(false);
}
/** Zones de l'image `a.g`, qui suit celle de l'appel d'avant. */
export const suivre = (a: Follow): Promise<Zones> => ailleurs({ a }, (seul) => follow(seul ? { ...a, reset: true } : a));
/** Visages de l'image `v.g`, et de quoi les retoucher dans la page (tuile « Visage »). */
export const visage = async (v: Demande): Promise<Visages & { rendre: typeof rendre }> => ({ ...(await ailleurs<Visages>({ v }, (seul) => visages(seul ? { ...v, reset: true } : v))), rendre });

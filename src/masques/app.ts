// Ce que Looks appelle : les masques d'une photo (`zone`) et ceux d'une vidéo (`suivre`), avec les modèles gardés par l'application.
import { looksModel } from "../looks";
import { modelsFrom } from "./ia";
import { follow, type Follow, type Zones } from "./suivi";

modelsFrom(looksModel);
export { teintes, zone } from "./index";

let worker: Worker | null = null, broken = false, n = 0;
const wait = new Map<number, { ok: (z: Zones) => void; no: (e: Error) => void }>();
function thread(): Worker {
  if (worker) return worker; const w = (worker = new Worker(new URL("./fil.ts", import.meta.url), { type: "module" }));
  w.onmessage = (e: MessageEvent<{ id: number; r?: Zones; e?: string; model?: string }>) => {
    const m = e.data; if (m.model) { const model = m.model; looksModel(model).then((b) => w.postMessage({ model, b }, [b.buffer as ArrayBuffer]), (x) => w.postMessage({ model, e: String((x as Error)?.message ?? x) })); return; }
    const p = wait.get(m.id); wait.delete(m.id); if (m.r) p?.ok(m.r); else p?.no(new Error(m.e));
  };
  w.onerror = (e) => { e.preventDefault(); const L = [...wait.values()]; wait.clear(); worker = null; w.terminate(); for (const p of L) p.no(new Error(e.message || "fil arrêté")); };
  return w;
}
/** Zones de l'image `a.g`, qui suit celle de l'appel d'avant. Si le calcul à part ne marche pas sur cet ordinateur, il se fait ici, plus lentement. */
export async function suivre(a: Follow): Promise<Zones> {
  if (!broken) try { return await new Promise<Zones>((ok, no) => { const w = thread(), id = ++n; wait.set(id, { ok, no }); w.postMessage({ id, a }); }); } catch (e) { const r = await follow({ ...a, reset: true }); console.warn("masques vidéo : calcul sur le fil principal", e); broken = true; worker?.terminate(); worker = null; return r; }
  return follow(a);
}

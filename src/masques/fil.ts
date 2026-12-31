// Fil de calcul à part pour les masques d'une vidéo et les visages : l'écran reste fluide pendant que la zone se calcule.
import { modelsFrom } from "./ia";
import { follow, type Follow } from "./suivi";
import { visages, type Demande } from "../visage/suivi";

const me = self as unknown as { postMessage(m: unknown, t?: Transferable[]): void; onmessage: ((e: MessageEvent) => void) | null; importScripts: (u: string) => void };
// L'outil de MediaPipe charge sa partie calcul par `importScripts`, refusé dans un fil « module » : on la lit et on l'exécute ici.
me.importScripts = (u) => { const r = new XMLHttpRequest(); r.open("GET", u, false); r.send(); if (r.status && r.status >= 400) throw new Error("Outil des masques introuvable."); (0, eval)(r.responseText); };
const wait = new Map<string, (b: Uint8Array | Error) => void>();
modelsFrom((name) => new Promise((ok, no) => { wait.set(name, (b) => (b instanceof Error ? no(b) : ok(b))); me.postMessage({ model: name }); }));

let queue: Promise<unknown> = Promise.resolve();
me.onmessage = (e: MessageEvent<{ id: number; a: Follow } | { id: number; v: Demande } | { model: string; b?: Uint8Array; e?: string }>) => {
  const m = e.data; if ("model" in m) { wait.get(m.model)?.(m.b ?? new Error(m.e)); return; }
  const ko = (x: unknown) => me.postMessage({ id: m.id, e: String((x as Error)?.message ?? x) });
  if ("v" in m) { queue = queue.then(() => visages(m.v)).then((r) => me.postMessage({ id: m.id, r }), ko); return; }
  queue = queue.then(() => follow(m.a)).then((r) => me.postMessage({ id: m.id, r }, [...new Set(r.z.map((x) => x.buffer as ArrayBuffer))]), ko);
};

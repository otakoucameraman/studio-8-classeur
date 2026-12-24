// La photo telle qu'elle partira (taille, qualité, filigrane), calculée par le moteur d'export lui-même.
import { api, Watermark } from "./api";

export interface Shot { files: string[]; maxEdge: number; quality: number; watermark: Watermark | null }

/** Une image à la fois dans `img` ; pendant ce temps, seul le dernier réglage compte.
 *  `get` rend les réglages, ou directement l'image. `done` : l'image affichée correspond aux réglages, ou l'erreur. */
export function livePreview(img: HTMLImageElement, get: () => Shot | null | Promise<ArrayBuffer>, done: (err?: unknown) => void = () => {}) {
  let busy = false, again = false, stopped = false;
  const draw = async () => {
    if (busy) { again = true; return; }
    busy = true;
    do {
      again = false;
      const s = get();
      let err: unknown;
      try {
        if (!s) throw null;
        const url = URL.createObjectURL(new Blob([s instanceof Promise ? await s : await api.galleryPreview(s.files, s.maxEdge, s.quality, s.watermark)], { type: "image/jpeg" }));
        URL.revokeObjectURL(img.src);
        if (stopped) { URL.revokeObjectURL(url); break; }
        img.src = url;
        await img.decode().catch(() => {}); // le nom ne change qu'avec l'image
      } catch (e) { err = e; img.removeAttribute("src"); }
      if (!again) done(err);
    } while (again);
    busy = false;
  };
  return { draw, stop: () => { stopped = true; URL.revokeObjectURL(img.src); } };
}

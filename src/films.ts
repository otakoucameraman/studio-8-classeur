// Les vidéos d'un album : les mesurer, en tirer une image fixe, et les déposer à la souris depuis le Finder ou l'Explorateur.
import { call, Entry, fileUrl, isTauri } from "./api";
import { toast } from "./ui";

export interface Film { e: Entry; w: number; h: number; d: number; poster: Blob; url: string }
export const isFilm = (e: { name: string }) => /\.(mp4|m4v|mov)$/i.test(e.name);
export const clock = (d: number) => `${Math.floor(d / 60)}:${String(Math.round(d) % 60).padStart(2, "0")}`;

/** Taille, durée et image fixe, lues par le lecteur du système ; l'image est prise là où la vidéo n'est pas noire. */
export function readFilm(e: Entry): Promise<Film> {
  return new Promise((done, fail) => {
    const v = document.createElement("video"), end = (f: () => void) => { clearTimeout(late); v.onerror = null; v.removeAttribute("src"); v.load(); f(); };
    const no = () => end(() => fail(new Error("cette vidéo ne s'ouvre pas sur cet ordinateur, exportez-la en MP4")));
    const late = setTimeout(no, 25000); v.muted = true; v.preload = "auto"; v.crossOrigin = "anonymous"; v.onerror = no;
    let step = 0; const at = () => [Math.min(1, v.duration * .2), v.duration * .12, v.duration * .35, v.duration * .6][step];
    v.onloadedmetadata = () => { if (!v.videoWidth || !isFinite(v.duration)) return no(); v.currentTime = at(); };
    v.onseeked = () => {
      const s = Math.min(1, 1920 / Math.max(v.videoWidth, v.videoHeight)), c = document.createElement("canvas"); c.width = Math.round(v.videoWidth * s); c.height = Math.round(v.videoHeight * s);
      c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
      const t = document.createElement("canvas"); t.width = t.height = 16; const x = t.getContext("2d")!; x.drawImage(c, 0, 0, 16, 16);
      const p = x.getImageData(0, 0, 16, 16).data; let sum = 0; for (let i = 0; i < p.length; i += 4) sum += p[i] + p[i + 1] + p[i + 2];
      if (sum / 768 < 28 && step < 3) { step++; v.currentTime = at(); return; }
      const [w, h, d] = [v.videoWidth, v.videoHeight, v.duration];
      c.toBlob((b) => (b ? end(() => done({ e, w, h, d, poster: b, url: URL.createObjectURL(b) })) : no()), "image/jpeg", .85);
    };
    v.src = fileUrl("media", e.path);
  });
}
/** Ce que le moteur attend pour l'envoi. */
export const forSend = async (l: Film[]) => Promise.all(l.map(async (f) => ({ path: f.e.path, w: f.w, h: f.h, d: f.d, poster: Array.from(new Uint8Array(await f.poster.arrayBuffer())) })));

/** Où est ce fichier déposé ? La fenêtre reçoit son contenu, pas son adresse : le Mac la retrouve par son nom et son poids ;
 *  sinon (Windows, disque non indexé) il est recopié dans le dossier temporaire. */
async function placeOf(f: File): Promise<string> {
  if (!isTauri) return "/Volumes/Baladeur 1/PHOTOS/" + f.name;
  if (navigator.userAgent.includes("Mac")) {
    const q = `kMDItemFSName == "${f.name.replace(/[\\"]/g, "\\$&")}" && kMDItemFSSize == ${f.size}`;
    const r = await call<{ stdout: string }>("looks_run", { args: ["mdfind", q] }).catch(() => null), hit = r?.stdout.split("\n").find((x) => x.startsWith("/"));
    if (hit) return hit;
  }
  const { tempDir, join } = await import("@tauri-apps/api/path"), { invoke } = await import("@tauri-apps/api/core");
  const dir = await join(await tempDir(), "studio8-depot", `${f.size}-${f.lastModified}`), path = await join(dir, f.name);
  await call("looks_fs", { op: "mkdir", a: dir, b: null });
  for (let i = 0; i === 0 || i < f.size; i += 16e6) await invoke("looks_write", new Uint8Array(await f.slice(i, i + 16e6).arrayBuffer()), { headers: { path: encodeURIComponent(path), append: i ? "1" : "0" } });
  return path;
}
/** Déposer des photos et des vidéos sur `el`. */
export function dropZone(el: HTMLElement, got: (paths: string[]) => void) {
  let deep = 0; const files = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files"), off = () => { deep = 0; el.classList.remove("drop-on"); };
  el.addEventListener("dragenter", (e) => { if (files(e)) { e.preventDefault(); deep++; el.classList.add("drop-on"); } });
  el.addEventListener("dragleave", (e) => { if (files(e) && --deep <= 0) off(); });
  el.addEventListener("dragover", (e) => { if (files(e)) { e.preventDefault(); e.dataTransfer!.dropEffect = "copy"; } });
  el.addEventListener("drop", async (e) => {
    if (!files(e)) return; e.preventDefault(); off();
    const dirs = [...e.dataTransfer!.items].some((x) => x.webkitGetAsEntry?.()?.isDirectory), l = [...e.dataTransfer!.files].filter((f) => f.size && /\.(jpe?g|png|tiff?|heic|webp|mp4|m4v|mov)$/i.test(f.name));
    if (!l.length) return void toast(dirs ? "Pour un dossier entier, cliquez sur « Changer de dossier… »." : "Déposez des photos, ou des vidéos MP4 ou MOV.", "err", 7000);
    if (l.some((f) => f.size > 5e8)) toast("Je retrouve vos fichiers…");
    const out: string[] = []; for (const f of l) try { out.push(await placeOf(f)); } catch (x) { toast(`« ${f.name} » n'a pas pu être déposé : ${x}`, "err", 9000); }
    if (out.length) got(out);
  });
}

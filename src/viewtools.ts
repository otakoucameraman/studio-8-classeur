// Aides à la visualisation pour la visionneuse plein écran (QuickLook) :
// loupe, alertes d'écrêtage (hautes lumières / ombres bouchées) et masque de netteté.
// Tout est en DOM + canvas pur, sans dépendance.
//
// Classes CSS utilisées (voir VIEWTOOLS_CSS plus bas, à recopier dans style.css) :
//   .q-loupe    : la loupe ronde qui suit la souris (position: fixed, dans <body>)
//   .q-overlay  : un calque canvas posé exactement sur la zone dessinée de l'image
//   .q-overlay.clip / .q-overlay.focus : variantes (écrêtage / netteté)
// Le parent qui reçoit le calque (en pratique .q-stage) doit être positionné (position: relative).
//
// IMPORTANT (lecture des pixels) : pour l'écrêtage et la netteté, il faut lire les pixels de l'image.
// Les protocoles maison (thumb/preview/full) envoient bien « Access-Control-Allow-Origin: * », mais
// l'image doit être chargée avec img.crossOrigin = "anonymous" AVANT de lui donner son src.
// Sinon on recharge une copie CORS de la même adresse (un peu plus lent) ; si ça échoue aussi,
// les fonctions renvoient null sans jamais lever d'erreur.

/** Rectangle réellement dessiné par l'image à l'écran (coordonnées fenêtre), même avec object-fit: contain. */
export function drawnRect(img: HTMLImageElement): DOMRect {
  const r = img.getBoundingClientRect();
  const cs = getComputedStyle(img);
  const px = (v: string) => parseFloat(v) || 0;
  // Boîte de contenu (sans bordure ni marge intérieure).
  const x = r.left + px(cs.borderLeftWidth) + px(cs.paddingLeft);
  const y = r.top + px(cs.borderTopWidth) + px(cs.paddingTop);
  const w = Math.max(0, r.width - px(cs.borderLeftWidth) - px(cs.borderRightWidth) - px(cs.paddingLeft) - px(cs.paddingRight));
  const hh = Math.max(0, r.height - px(cs.borderTopWidth) - px(cs.borderBottomWidth) - px(cs.paddingTop) - px(cs.paddingBottom));
  const nw = img.naturalWidth, nh = img.naturalHeight;
  const fit = cs.objectFit;
  if (!nw || !nh || !w || !hh || fit === "fill" || !fit) return new DOMRect(x, y, w, hh);
  let s = fit === "cover" ? Math.max(w / nw, hh / nh) : Math.min(w / nw, hh / nh);
  if (fit === "none") s = 1;
  if (fit === "scale-down") s = Math.min(1, Math.min(w / nw, hh / nh));
  const dw = nw * s, dh = nh * s;
  // object-position supposé centré (valeur par défaut).
  return new DOMRect(x + (w - dw) / 2, y + (hh - dh) / 2, dw, dh);
}

/** Attend que l'image soit chargée (résout tout de suite si c'est déjà le cas). false si erreur. */
export function whenLoaded(img: HTMLImageElement): Promise<boolean> {
  if (img.complete && img.naturalWidth > 0) return Promise.resolve(true);
  return new Promise((res) => {
    const ok = () => { off(); res(img.naturalWidth > 0); };
    const ko = () => { off(); res(false); };
    const off = () => { img.removeEventListener("load", ok); img.removeEventListener("error", ko); };
    img.addEventListener("load", ok); img.addEventListener("error", ko);
  });
}

// ------------------------------------------------------------------ calques : position

/** Place le canvas exactement sur la zone dessinée de l'image (le canvas doit être dans le DOM). */
export function positionOverlay(canvas: HTMLCanvasElement, img: HTMLImageElement) {
  const d = drawnRect(img);
  const parent = (canvas.offsetParent as HTMLElement | null) || document.body;
  const p = parent.getBoundingClientRect();
  const isBody = parent === document.body || parent === document.documentElement;
  const left = d.left - (isBody ? 0 : p.left + parent.clientLeft) + (isBody ? window.scrollX : parent.scrollLeft);
  const top = d.top - (isBody ? 0 : p.top + parent.clientTop) + (isBody ? window.scrollY : parent.scrollTop);
  const s = canvas.style;
  s.position = "absolute"; s.pointerEvents = "none";
  s.left = left + "px"; s.top = top + "px"; s.width = d.width + "px"; s.height = d.height + "px";
  s.display = d.width > 0 && d.height > 0 ? "" : "none";
}

/** Garde le calque aligné (redimensionnement, plein écran, zoom, défilement). Renvoie la fonction de débranchement. */
export function keepAligned(canvas: HTMLCanvasElement, img: HTMLImageElement): () => void {
  let raf = 0;
  const go = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => positionOverlay(canvas, img)); };
  const ro = new ResizeObserver(go);
  ro.observe(img);
  if (img.parentElement) ro.observe(img.parentElement);
  window.addEventListener("resize", go);
  document.addEventListener("fullscreenchange", go);
  document.addEventListener("scroll", go, true); // défilement de .q-stage quand l'image est zoomée
  img.addEventListener("load", go);
  positionOverlay(canvas, img);
  return () => {
    cancelAnimationFrame(raf); ro.disconnect();
    window.removeEventListener("resize", go);
    document.removeEventListener("fullscreenchange", go);
    document.removeEventListener("scroll", go, true);
    img.removeEventListener("load", go);
  };
}

/** Raccourci : insère le calque juste après l'image, l'aligne et le garde aligné. Renvoie la fonction pour l'enlever. */
export function showOverlay(img: HTMLImageElement, canvas: HTMLCanvasElement): () => void {
  img.after(canvas);
  const off = keepAligned(canvas, img);
  return () => { off(); canvas.remove(); };
}

// ------------------------------------------------------------------ lecture des pixels

/** Copie réduite de l'image (bord long ≤ maxEdge) en ImageData. null si impossible (image protégée, erreur). */
export async function pixels(img: HTMLImageElement, maxEdge: number): Promise<ImageData | null> {
  try {
    if (!(await whenLoaded(img))) return null;
    const read = (src: HTMLImageElement): ImageData | null => {
      const s = Math.min(1, maxEdge / Math.max(src.naturalWidth, src.naturalHeight));
      const w = Math.max(1, Math.round(src.naturalWidth * s)), hh = Math.max(1, Math.round(src.naturalHeight * s));
      const c = document.createElement("canvas"); c.width = w; c.height = hh;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(src, 0, 0, w, hh);
      return ctx.getImageData(0, 0, w, hh); // lève une erreur si le canvas est « contaminé »
    };
    try { return read(img); } catch { /* pas de CORS sur cette image : on tente une copie CORS */ }
    if (img.crossOrigin) return null;
    const src = img.currentSrc || img.src;
    if (!src || src.startsWith("data:") || src.startsWith("blob:")) return null;
    const copy = new Image();
    copy.crossOrigin = "anonymous"; // AVANT src, sinon sans effet
    copy.decoding = "async";
    copy.src = src;
    if (!(await whenLoaded(copy))) return null;
    try { return read(copy); } catch { return null; }
  } catch { return null; }
}

/** Couleur CSS -> [r,g,b]. */
function rgbOf(color: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (m) { const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
  try {
    const c = document.createElement("canvas"); c.width = c.height = 1;
    const x = c.getContext("2d")!; x.fillStyle = color; x.fillRect(0, 0, 1, 1);
    const d = x.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2]];
  } catch { return [0, 255, 60]; }
}

/** Mot RGBA 32 bits dans l'ordre mémoire de la machine (pour écrire vite via Uint32Array). */
const LE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
function word(r: number, g: number, b: number, a: number) {
  return (LE ? ((a << 24) | (b << 16) | (g << 8) | r) : ((r << 24) | (g << 16) | (b << 8) | a)) >>> 0;
}

export function toCanvas(out: ImageData, cls: string): HTMLCanvasElement | null {
  const c = document.createElement("canvas");
  c.width = out.width; c.height = out.height; c.className = "q-overlay " + cls;
  const x = c.getContext("2d");
  if (!x) return null;
  x.putImageData(out, 0, 0);
  return c;
}

// ------------------------------------------------------------------ calculs purs (testables sans DOM)

/**
 * Masque d'écrêtage : rouge si un canal ≥ hi, bleu si tous les canaux ≤ lo.
 * src = RGBA, dst = RGBA de même taille (rempli ici). Renvoie le nombre de pixels [cramés, bouchés].
 */
export function clipMask(src: Uint8ClampedArray, dst: Uint8ClampedArray, hi = 250, lo = 5, alpha = 200): [number, number] {
  const o = new Uint32Array(dst.buffer, dst.byteOffset, dst.length >> 2);
  const red = word(255, 0, 0, alpha), blue = word(0, 90, 255, alpha);
  let nHi = 0, nLo = 0;
  for (let i = 0, j = 0; i < o.length; i++, j += 4) {
    const r = src[j], g = src[j + 1], b = src[j + 2];
    if (r >= hi || g >= hi || b >= hi) { o[i] = red; nHi++; }
    else if (r <= lo && g <= lo && b <= lo) { o[i] = blue; nLo++; }
    else o[i] = 0;
  }
  return [nHi, nLo];
}

/**
 * Masque de netteté : luminance -> gradient de Sobel -> seuil adaptatif -> dilatation légère.
 * threshold < 1 : part des pixels les plus nets à marquer (0.06 = 6 %) ; threshold ≥ 1 : seuil absolu (0-1020).
 * Renvoie le seuil effectivement utilisé.
 */
export function focusMask(src: Uint8ClampedArray, w: number, hh: number, dst: Uint8ClampedArray, threshold = 0.06, rgb: [number, number, number] = [40, 255, 60], alpha = 235): number {
  const n = w * hh;
  // 1) luminance (Rec.709 approchée en entiers)
  const L = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) L[i] = (src[j] * 54 + src[j + 1] * 183 + src[j + 2] * 19) >> 8;
  // 2) Sobel |gx|+|gy| (divisé par 2 pour tenir dans 0-1020) + histogramme
  const G = new Uint16Array(n);
  const hist = new Uint32Array(1021);
  for (let y = 1; y < hh - 1; y++) {
    let p = y * w + 1;
    for (let x = 1; x < w - 1; x++, p++) {
      const a = L[p - w - 1], b = L[p - w], c = L[p - w + 1], d = L[p - 1], f = L[p + 1], g = L[p + w - 1], k = L[p + w], m = L[p + w + 1];
      const gx = c + 2 * f + m - a - 2 * d - g;
      const gy = g + 2 * k + m - a - 2 * b - c;
      const v = ((gx < 0 ? -gx : gx) + (gy < 0 ? -gy : gy)) >> 1;
      G[p] = v; hist[v]++;
    }
  }
  // 3) seuil adaptatif : on garde le haut de la distribution, avec un plancher contre le bruit des aplats
  let t: number;
  if (threshold >= 1) t = Math.min(1020, Math.round(threshold));
  else {
    const want = Math.max(1, Math.round(n * Math.min(0.5, Math.max(0.001, threshold))));
    let acc = 0; t = 1020;
    while (t > 0 && acc + hist[t] < want) acc += hist[t--];
    t = Math.max(t, 40);
  }
  // 4) dilatation en croix (3x3) + peinture
  const o = new Uint32Array(dst.buffer, dst.byteOffset, dst.length >> 2);
  o.fill(0);
  const col = word(rgb[0], rgb[1], rgb[2], alpha);
  for (let y = 1; y < hh - 1; y++) {
    let p = y * w + 1;
    for (let x = 1; x < w - 1; x++, p++) {
      if (G[p] >= t) { o[p] = col; o[p - 1] = col; o[p + 1] = col; o[p - w] = col; o[p + w] = col; }
    }
  }
  return t;
}

// ------------------------------------------------------------------ calques : écrêtage et netteté

/**
 * Alertes d'écrêtage (comme la touche J de Lightroom). Renvoie un canvas .q-overlay.clip
 * à placer avec showOverlay(img, canvas), ou null si les pixels ne sont pas lisibles.
 * Attend le chargement de l'image si besoin. Ne lève jamais d'erreur.
 */
export async function clipOverlay(img: HTMLImageElement, opts: { hi?: number; lo?: number; maxEdge?: number } = {}): Promise<HTMLCanvasElement | null> {
  try {
    const px = await pixels(img, opts.maxEdge ?? 2000);
    if (!px) return null;
    const out = new ImageData(px.width, px.height);
    const [nHi, nLo] = clipMask(px.data, out.data, opts.hi ?? 250, opts.lo ?? 5);
    const c = toCanvas(out, "clip");
    if (c) { c.dataset.hi = String(nHi); c.dataset.lo = String(nLo); c.dataset.total = String(px.width * px.height); }
    return c;
  } catch { return null; }
}

/**
 * Masque de netteté / focus peaking (comme Capture One). Renvoie un canvas .q-overlay.focus
 * à placer avec showOverlay(img, canvas), ou null si les pixels ne sont pas lisibles.
 * threshold : part des pixels les plus nets (défaut 0.06) ou seuil absolu si ≥ 1. color : couleur CSS (défaut vert vif).
 */
export async function focusOverlay(img: HTMLImageElement, opts: { threshold?: number; color?: string; maxEdge?: number } = {}): Promise<HTMLCanvasElement | null> {
  try {
    const px = await pixels(img, opts.maxEdge ?? 1600);
    if (!px) return null;
    const out = new ImageData(px.width, px.height);
    const t = focusMask(px.data, px.width, px.height, out.data, opts.threshold ?? 0.06, rgbOf(opts.color ?? "#28ff3c"));
    const c = toCanvas(out, "focus");
    if (c) c.dataset.threshold = String(t);
    return c;
  } catch { return null; }
}

// ------------------------------------------------------------------ loupe

/**
 * Loupe ronde qui suit la souris au-dessus de l'image : affiche les pixels de l'image pleine
 * résolution (fullUrl, chargée une seule fois au premier survol). Molette : 1x / 2x / 4x (par rapport au 100 %).
 * Si l'image pleine définition est petite (moins de 2x la taille affichée), on démarre à 2x.
 * Tant que fullUrl n'est pas chargée, la loupe agrandit l'image affichée.
 */
export function attachLoupe(container: HTMLElement, img: HTMLImageElement, fullUrl: string, opts: { size?: number; levels?: number[] } = {}): { destroy(): void } {
  const size = opts.size ?? 220;
  const levels = opts.levels ?? [1, 2, 4];
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const el = document.createElement("div");
  el.className = "q-loupe";
  const cv = document.createElement("canvas");
  cv.width = cv.height = Math.round(size * dpr);
  cv.style.width = cv.style.height = size + "px";
  const tag = document.createElement("span");
  tag.className = "q-loupe-tag";
  el.append(cv, tag);
  Object.assign(el.style, { position: "fixed", width: size + "px", height: size + "px", left: "0", top: "0", pointerEvents: "none", display: "none", zIndex: "1000" });
  document.body.append(el);
  const ctx = cv.getContext("2d")!;

  let full: HTMLImageElement | null = null, fullOk = false, lvl = -1, raf = 0, mx = 0, my = 0, dead = false;
  const load = () => {
    if (full) return;
    full = new Image();
    full.decoding = "async";
    full.onload = () => { fullOk = full!.naturalWidth > 0; if (fullOk && lvl < 0) pickDefault(); draw(); };
    full.onerror = () => { fullOk = false; };
    full.src = fullUrl;
  };
  const pickDefault = () => {
    const d = drawnRect(img);
    const fw = fullOk ? full!.naturalWidth : img.naturalWidth;
    lvl = fw < d.width * 2 ? Math.min(1, levels.length - 1) : 0;
  };

  const draw = () => {
    raf = 0;
    if (dead) return;
    const d = drawnRect(img);
    if (!img.naturalWidth || d.width <= 0 || mx < d.left || my < d.top || mx > d.right || my > d.bottom) { el.style.display = "none"; return; }
    if (lvl < 0) pickDefault();
    const src = fullOk ? full! : img;
    const zoom = levels[lvl] ?? 1;
    // Facteur source -> écran : au 100 %, 1 pixel source = 1 pixel physique de l'écran.
    const fx = (mx - d.left) / d.width, fy = (my - d.top) / d.height;
    const sw = src.naturalWidth, sh = src.naturalHeight;
    // Sans l'image pleine, on rapporte l'agrandissement à la taille réelle de l'original estimée par l'aperçu.
    const k = fullOk ? 1 : Math.max(1, d.width * dpr / sw);
    const span = cv.width / (zoom * k); // nombre de pixels source visibles dans la loupe
    const sx = fx * sw - span / 2, sy = fy * sh - span / 2;
    ctx.imageSmoothingEnabled = zoom * k < 2;
    ctx.fillStyle = "#111"; ctx.fillRect(0, 0, cv.width, cv.height);
    try { ctx.drawImage(src, sx, sy, span, span, 0, 0, cv.width, cv.height); } catch { /* image pas encore décodée */ }
    tag.textContent = (fullOk ? "" : "aperçu · ") + Math.round(zoom * 100) + " %";
    el.style.display = "";
    el.style.transform = `translate(${Math.round(mx - size / 2)}px, ${Math.round(my - size / 2)}px)`;
  };
  const ask = () => { if (!raf) raf = requestAnimationFrame(draw); };

  const move = (e: PointerEvent) => { mx = e.clientX; my = e.clientY; load(); ask(); };
  const leave = () => { el.style.display = "none"; };
  const wheel = (e: WheelEvent) => {
    const d = drawnRect(img);
    if (e.clientX < d.left || e.clientY < d.top || e.clientX > d.right || e.clientY > d.bottom) return;
    e.preventDefault();
    if (lvl < 0) pickDefault();
    lvl = Math.max(0, Math.min(levels.length - 1, lvl + (e.deltaY < 0 ? 1 : -1)));
    mx = e.clientX; my = e.clientY; ask();
  };
  container.addEventListener("pointermove", move);
  container.addEventListener("pointerleave", leave);
  container.addEventListener("wheel", wheel, { passive: false });
  container.classList.add("q-loupe-on");

  return {
    destroy() {
      dead = true;
      cancelAnimationFrame(raf);
      container.removeEventListener("pointermove", move);
      container.removeEventListener("pointerleave", leave);
      container.removeEventListener("wheel", wheel);
      container.classList.remove("q-loupe-on");
      if (full) { full.onload = full.onerror = null; full.src = ""; }
      el.remove();
    },
  };
}

/** Styles à recopier dans src/style.css (ou à injecter une fois). */
export const VIEWTOOLS_CSS = `
.q-stage { position: relative; }
.q-overlay { position: absolute; pointer-events: none; image-rendering: auto; }
.q-overlay.clip { opacity: .85; }
.q-overlay.focus { opacity: .9; mix-blend-mode: screen; }
.q-loupe { border-radius: 50%; overflow: hidden; border: 2px solid rgba(255,255,255,.9); box-shadow: 0 6px 24px rgba(0,0,0,.55), 0 0 0 1px rgba(0,0,0,.5); background: #111; will-change: transform; }
.q-loupe canvas { display: block; }
.q-loupe-tag { position: absolute; left: 50%; bottom: 10px; transform: translateX(-50%); font: 600 11px/1 system-ui, sans-serif; color: #fff; background: rgba(0,0,0,.6); padding: 3px 7px; border-radius: 8px; white-space: nowrap; }
.q-loupe-on img { cursor: none !important; }
`;

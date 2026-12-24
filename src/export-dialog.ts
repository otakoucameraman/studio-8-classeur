// Fenêtre « Exporter des JPEG pour le client » : choix des photos, réglages tout prêts, filigrane, aperçu.
import { runJob } from "./jobs";
import { api, COLORS, fileUrl, pickFile, pickFolder, reveal } from "./api";
import { activeChips, Filters, Host, openAdvanced, Photo, rateBar, Shots, sortControl, sorter } from "./filters";
import { exportDest, finishedHint, h, isExportFolder, isExportsPlace, modal, noteExport, plural, saveSettings, settings, toast } from "./ui";

/** Première étape : cocher les photos, avec les mêmes étoiles, couleurs et tris que dans Trier. */
function picker(pool: Photo[], chosen: Set<string>, changed: () => void) {
  const f = new Filters(), shots = new Shots(), sort = { ...settings.trierSort };
  let onlyChosen = false, shown: Photo[] = [], anchor = -1;
  const bar = h("div.exp-bar"), chips = h("div.factive"), grid = h("div.exp-grid"), count = h("div.exp-count");
  const tiles = new Map<string, HTMLElement>();
  const order = () => [...pool].sort(sorter<Photo>(sort.key, sort.dir, (x) => shots.get(x)));
  const host: Host<Photo> = { f, pool: () => pool, shot: (x) => shots.get(x), progress: () => shots.progress, change: () => draw(), found: () => shown.length };
  const paint = () => {
    for (const [p, el] of tiles) el.classList.toggle("on", chosen.has(p));
    const vis = new Set(shown.map((x) => x.path)), hidden = [...chosen].filter((p) => !vis.has(p)).length;
    count.replaceChildren(h("strong", plural(chosen.size, "photo choisie", "photos choisies")), h("span.muted", `sur ${pool.length}`),
      // Une photo cochée puis masquée par un filtre partirait quand même : on le dit.
      ...(hidden ? [h("span.warn", `dont ${hidden} que le filtre cache`), h("button.mini", { onclick: () => { for (const p of [...chosen]) if (!vis.has(p)) chosen.delete(p); paint(); } }, "Ne garder que les photos affichées")] : []));
    changed();
  };
  const tile = (x: Photo) => {
    let el = tiles.get(x.path);
    if (!el) {
      el = h("div.exp-ph", { title: x.name, onclick: (e: MouseEvent) => {
        const i = shown.indexOf(x), on = !chosen.has(x.path);
        // Maj + clic : toute la suite depuis la dernière photo touchée.
        const list = e.shiftKey && anchor >= 0 ? shown.slice(Math.min(anchor, i), Math.max(anchor, i) + 1) : [x];
        for (const y of list) if (on) chosen.add(y.path); else chosen.delete(y.path);
        anchor = i; paint();
      } }, h("img", { loading: "lazy", draggable: false, src: fileUrl("thumb", x.path, x.mtime) }), h("div.mk", x.label ? h("span.dot." + x.label) : null, x.rating > 0 ? "★".repeat(x.rating) : x.rating < 0 ? "Rejetée" : ""), h("div.nm", x.name), h("span.ck", "✓"));
      tiles.set(x.path, el);
    }
    return el;
  };
  const draw = () => {
    const redraw = () => draw();
    shown = order().filter((x) => f.test(x, shots.get(x)) && (!onlyChosen || chosen.has(x.path)));
    anchor = -1;
    const all = shown.length > 0 && shown.every((x) => chosen.has(x.path));
    bar.replaceChildren(rateBar(f, redraw),
      h("div.grp", ...COLORS.map((c) => h("button.dotbtn" + (f.get("label").has(c) ? ".on" : ""), { title: settings.labels[c].name, onclick: () => { f.toggle("label", c, true); draw(); } }, h("span.dot." + c)))),
      sortControl(sort, redraw),
      h("button.small", { onclick: () => openAdvanced(host) }, "Recherche avancée…"), h("div.grow"),
      h("label.check", h("input", { type: "checkbox", checked: onlyChosen, onchange: (e: Event) => { onlyChosen = (e.target as HTMLInputElement).checked; draw(); } }), "Voir les choisies"),
      h("button.small.pick-all", { title: "Agit sur les photos affichées", onclick: () => { for (const x of shown) if (all) chosen.delete(x.path); else chosen.add(x.path); draw(); } }, all ? "Tout décocher" : "Tout cocher"));
    chips.replaceChildren(...activeChips(f, redraw));
    grid.replaceChildren(...(shown.length ? shown.map(tile) : [h("p.muted", "Aucune photo ne correspond.")]));
    paint();
    if (f.needs("shot", sort.key, false)) void shots.load(pool, redraw);
  };
  draw();
  return { el: h("div", bar, chips, grid, count), files: () => order().filter((x) => chosen.has(x.path)).map((x) => x.path), stop: () => shots.stop() };
}

/** `pool` : les photos proposées ; `initial` : celles déjà cochées. */
export function openExport(pool: Photo[], initial: string[], baseFolder: string, projectName: string) {
  if (!pool.length) return void toast("Aucune photo à exporter ici.");
  const chosen = new Set(initial);
  const m = modal("Exporter en JPEG", { wide: true, onClose: () => pick.stop() });
  const wm = settings.watermark;
  const st = { preset: settings.presets[0], maxEdge: settings.presets[0].maxEdge as number | null, quality: settings.presets[0].quality, useWm: settings.presets[0].watermark, dest: "" };
  wm.position = settings.presets[0].position; wm.opacity = settings.presets[0].opacity; wm.scale = settings.presets[0].scale;

  const prevImg = h("img", { src: fileUrl("preview", pool[0].path) }) as HTMLImageElement;
  const overlay = h("div.wm-layer");
  const preview = h("div.wm-preview", prevImg, overlay);

  const drawOverlay = () => {
    overlay.replaceChildren();
    overlay.className = "wm-layer pos-" + wm.position;
    if (!st.useWm) return;
    const make = () => wm.logo
      ? h("img.wm-logo", { src: fileUrl("full", wm.logo), style: `width:${wm.scale * 100}%;opacity:${wm.opacity}` })
      : h("span.wm-text", { style: `font-size:${Math.max(6, wm.scale * 100 / Math.max(4, wm.text.length) * 1.75)}cqw;opacity:${wm.opacity}` }, wm.text);
    if (wm.position === "tile") for (let i = 0; i < 18; i++) overlay.append(make()); else overlay.append(make());
  };

  const sizeSel = h("select", { onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; st.maxEdge = v ? +v : null; } },
    ...[["800", "800 px (très léger)"], ["1000", "1000 px"], ["1600", "1600 px (sélection)"], ["2048", "2048 px"], ["3000", "3000 px"], ["", "Taille d'origine"]].map(([v, t]) => h("option", { value: v, selected: String(st.maxEdge ?? "") === v }, t)));
  const qLabel = h("span.val", String(st.quality));
  const q = h("input", { type: "range", min: 20, max: 100, value: st.quality, oninput: (e: Event) => { st.quality = +(e.target as HTMLInputElement).value; qLabel.textContent = String(st.quality); } }) as HTMLInputElement;
  const wmOn = h("input", { type: "checkbox", checked: st.useWm, onchange: (e: Event) => { st.useWm = (e.target as HTMLInputElement).checked; wmBox.classList.toggle("off", !st.useWm); drawOverlay(); } }) as HTMLInputElement;
  const text = h("input", { type: "text", value: wm.text, oninput: (e: Event) => { wm.text = (e.target as HTMLInputElement).value; drawOverlay(); } });
  const logoName = h("span.muted.small", wm.logo ? wm.logo.split(/[\\/]/).pop() : "aucun");
  const pos = h("select", { onchange: (e: Event) => { wm.position = (e.target as HTMLSelectElement).value; drawOverlay(); } },
    ...[["center", "Au centre"], ["tile", "Mosaïque (toute l'image)"], ["bottom-right", "En bas à droite"], ["bottom-left", "En bas à gauche"]].map(([v, t]) => h("option", { value: v, selected: wm.position === v }, t)));
  const op = h("input", { type: "range", min: 5, max: 100, value: Math.round(wm.opacity * 100), oninput: (e: Event) => { wm.opacity = +(e.target as HTMLInputElement).value / 100; drawOverlay(); } });
  const sc = h("input", { type: "range", min: 5, max: 90, value: Math.round(wm.scale * 100), oninput: (e: Event) => { wm.scale = +(e.target as HTMLInputElement).value / 100; drawOverlay(); } });
  const wmBox = h("div.wm-box" + (st.useWm ? "" : ".off"),
    h("label.field", h("span", "Texte"), text),
    h("div.field", h("span", "Logo PNG (remplace le texte)"), h("div.row", h("button.small", { onclick: async () => { const f = await pickFile("Logo (PNG transparent)", ["png"]); if (f) { wm.logo = f; logoName.textContent = f.split(/[\\/]/).pop()!; drawOverlay(); } } }, "Choisir…"), h("button.small", { onclick: () => { wm.logo = null; logoName.textContent = "aucun"; drawOverlay(); } }, "Retirer"), logoName)),
    h("label.field", h("span", "Position"), pos),
    h("label.field", h("span", "Transparence"), op),
    h("label.field", h("span", "Taille"), sc));

  const destLabel = h("div.path", "…");
  const destHint = h("span.hint");
  // Les photos finies (« Haute qualité ») vont dans le dossier à part du projet, jamais dedans.
  const setDest = async (p: typeof st.preset) => {
    st.dest = ""; destLabel.textContent = "…"; go.disabled = true; destHint.textContent = "";
    const d = await exportDest(baseFolder, p.folder).catch((e) => { toast("Dossier introuvable : " + e, "err", 7000); return ""; });
    if (st.preset !== p || st.dest) return; // autre réglage ou autre dossier choisi entre-temps
    setPath(d);
  };
  const hintFor = (d: string) => (isExportsPlace(d) || isExportFolder(st.preset.folder) ? finishedHint(d) : "");
  const ready = () => { go.disabled = !st.dest || !chosen.size; go.textContent = chosen.size ? `Exporter ${plural(chosen.size, "photo")}` : "Exporter"; };
  const setPath = (d: string) => { st.dest = d; destLabel.textContent = d || "Choisissez un dossier avec « Changer… »"; destHint.textContent = hintFor(d); ready(); };
  const rename = h("input", { type: "text", placeholder: "Garder les noms d'origine", value: "" }) as HTMLInputElement;

  const presetBtns = settings.presets.map((p) => h("button.preset" + (p === st.preset ? ".on" : ""), { onclick: (e: Event) => {
    st.preset = p; st.maxEdge = p.maxEdge; st.quality = p.quality; st.useWm = p.watermark;
    wm.position = p.position; wm.opacity = p.opacity; wm.scale = p.scale;
    sizeSel.querySelectorAll("option").forEach((o) => ((o as HTMLOptionElement).selected = o.getAttribute("value") === String(p.maxEdge ?? "")));
    q.value = String(p.quality); qLabel.textContent = String(p.quality); wmOn.checked = p.watermark; wmBox.classList.toggle("off", !p.watermark);
    (pos as HTMLSelectElement).value = p.position; (op as HTMLInputElement).value = String(Math.round(p.opacity * 100)); (sc as HTMLInputElement).value = String(Math.round(p.scale * 100));
    void setDest(p);
    presetBtns.forEach((b) => b.classList.remove("on")); (e.currentTarget as HTMLElement).classList.add("on");
    drawOverlay();
  } }, h("strong", p.name), h("span.small.muted", p.desc)));

  const go = h("button.primary", { disabled: true }, "Exporter") as HTMLButtonElement;
  const step1 = h("button", { onclick: () => step(1) }, ""), step2 = h("button", { onclick: () => step(2) }, "2. Taille, filigrane, destination");
  const pick = picker(pool, chosen, () => { step1.textContent = `1. Photos (${chosen.size})`; ready(); });
  const settingsBox = h("div",
    h("div.presets", ...presetBtns),
    h("div.export-grid",
      h("div", preview, h("p.muted.small", "Aperçu indicatif du filigrane sur la première photo choisie.")),
      h("div.export-form",
        h("label.field", h("span", "Taille"), sizeSel),
        h("label.field", h("span", "Qualité JPEG ", qLabel), q),
        h("label.check", wmOn, "Filigrane"), wmBox,
        h("div.field", h("span", "Destination"), destLabel, destHint, h("button.small", { onclick: async () => { const p = await pickFolder("Exporter vers…", baseFolder); if (p) setPath(p); } }, "Changer…")),
        h("label.field", h("span", "Renommer"), rename, h("span.hint", "{projet}_{n} → " + (projectName || "Projet") + "_001.jpg")),
      )),
    h("p.muted.small", "Les RAW sont exportés à partir de l'aperçu JPEG de l'appareil (rendu boîtier) : parfait pour une sélection. Pour une livraison retouchée, exportez depuis Lightroom ou Capture One."),
  );
  const step = (n: 1 | 2) => {
    step1.classList.toggle("on", n === 1); step2.classList.toggle("on", n === 2);
    pick.el.style.display = n === 1 ? "" : "none"; settingsBox.style.display = n === 2 ? "" : "none";
    if (n === 2 && chosen.size) { const src = fileUrl("preview", pick.files()[0]); if (prevImg.getAttribute("src") !== src) prevImg.src = src; }
  };
  m.body.append(h("div.seg.exp-steps", step1, step2), pick.el, settingsBox);
  step(1);
  drawOverlay();
  go.addEventListener("click", async () => {
    const files = pick.files();
    saveSettings();
    m.close();
    try {
      const r = await runJob(`Export JPEG · ${plural(files.length, "photo")}`, (job) => api.exportJpeg({
        files, dest: st.dest, maxEdge: st.maxEdge, quality: st.quality, rename: rename.value || null, project: projectName,
        watermark: st.useWm ? { text: wm.text, logo: wm.logo, position: wm.position, opacity: wm.opacity, scale: wm.scale } : null,
      }, job), (x) => plural(x.exported, "photo exportée", "photos exportées") + (x.failed.length ? ` · ${x.failed.length} en échec` : ""));
      if (r.failed.length) toast(`${r.exported} exportées, ${r.failed.length} en échec : ${r.failed[0][1]}`, "err", 9000);
      else toast(plural(r.exported, "photo exportée", "photos exportées"), "ok");
      if (r.exported) noteExport(r.dest, projectName, r.exported);
      reveal(r.dest);
    } catch (e) { toast("Échec de l'export : " + e, "err"); }
  });
  m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), go);
  void setDest(st.preset);
}

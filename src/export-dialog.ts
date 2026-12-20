// Fenêtre « Exporter des JPEG pour le client » : réglages tout prêts, filigrane, aperçu.
import { api, fileUrl, join, listen, pickFile, pickFolder, reveal } from "./api";
import { h, modal, plural, progressBar, saveSettings, settings, toast } from "./ui";

export function openExport(files: string[], baseFolder: string, projectName: string) {
  const m = modal(`Exporter ${plural(files.length, "photo")} en JPEG`, { wide: true });
  const wm = settings.watermark;
  const st = { preset: settings.presets[0], maxEdge: settings.presets[0].maxEdge as number | null, quality: settings.presets[0].quality, useWm: settings.presets[0].watermark, dest: join(baseFolder, settings.presets[0].folder) };
  wm.position = settings.presets[0].position; wm.opacity = settings.presets[0].opacity; wm.scale = settings.presets[0].scale;

  const prevImg = h("img", { src: fileUrl("preview", files[0]) }) as HTMLImageElement;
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

  const destLabel = h("div.path", st.dest);
  const rename = h("input", { type: "text", placeholder: "Garder les noms d'origine", value: "" }) as HTMLInputElement;

  const presetBtns = settings.presets.map((p) => h("button.preset" + (p === st.preset ? ".on" : ""), { onclick: (e: Event) => {
    st.preset = p; st.maxEdge = p.maxEdge; st.quality = p.quality; st.useWm = p.watermark;
    wm.position = p.position; wm.opacity = p.opacity; wm.scale = p.scale; st.dest = join(baseFolder, p.folder);
    sizeSel.querySelectorAll("option").forEach((o) => ((o as HTMLOptionElement).selected = o.getAttribute("value") === String(p.maxEdge ?? "")));
    q.value = String(p.quality); qLabel.textContent = String(p.quality); wmOn.checked = p.watermark; wmBox.classList.toggle("off", !p.watermark);
    (pos as HTMLSelectElement).value = p.position; (op as HTMLInputElement).value = String(Math.round(p.opacity * 100)); (sc as HTMLInputElement).value = String(Math.round(p.scale * 100));
    destLabel.textContent = st.dest;
    presetBtns.forEach((b) => b.classList.remove("on")); (e.currentTarget as HTMLElement).classList.add("on");
    drawOverlay();
  } }, h("strong", p.name), h("span.small.muted", p.desc)));

  const prog = progressBar(); prog.el.style.display = "none";
  m.body.append(
    h("div.presets", ...presetBtns),
    h("div.export-grid",
      h("div", preview, h("p.muted.small", "Aperçu indicatif du filigrane sur la première photo.")),
      h("div.export-form",
        h("label.field", h("span", "Taille"), sizeSel),
        h("label.field", h("span", "Qualité JPEG ", qLabel), q),
        h("label.check", wmOn, "Filigrane"), wmBox,
        h("div.field", h("span", "Destination"), destLabel, h("button.small", { onclick: async () => { const p = await pickFolder("Exporter vers…", baseFolder); if (p) { st.dest = p; destLabel.textContent = p; } } }, "Changer…")),
        h("label.field", h("span", "Renommer"), rename, h("span.hint", "{projet}_{n} → " + (projectName || "Projet") + "_001.jpg")),
      )),
    h("p.muted.small", "Les RAW sont exportés à partir de l'aperçu JPEG de l'appareil (rendu boîtier) : parfait pour une sélection. Pour une livraison retouchée, exportez depuis Lightroom ou Capture One."),
    prog.el,
  );
  drawOverlay();
  const go = h("button.primary", { onclick: async () => {
    (go as HTMLButtonElement).disabled = true; prog.el.style.display = "";
    saveSettings();
    const off = await listen<{ done: number; total: number; name: string }>("copy-progress", (p) => prog.set(p.done, p.total, p.name));
    try {
      const r = await api.exportJpeg({
        files, dest: st.dest, maxEdge: st.maxEdge, quality: st.quality, rename: rename.value || null, project: projectName,
        watermark: st.useWm ? { text: wm.text, logo: wm.logo, position: wm.position, opacity: wm.opacity, scale: wm.scale } : null,
      });
      m.close();
      if (r.failed.length) toast(`${r.exported} exportées, ${r.failed.length} en échec : ${r.failed[0][1]}`, "err", 9000);
      else toast(plural(r.exported, "photo exportée", "photos exportées"), "ok");
      reveal(r.dest);
    } catch (e) { toast("Échec de l'export : " + e, "err"); (go as HTMLButtonElement).disabled = false; }
    finally { off(); }
  } }, "Exporter");
  m.foot.append(h("button", { onclick: () => m.close() }, "Annuler"), go);
}

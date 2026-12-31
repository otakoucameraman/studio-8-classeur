/* Un faux Photoshop, juste assez vrai pour essayer main.js dans un navigateur : calques, groupe, masque, historique, mode modal, pixels. */
(() => {
  const F = window.FAUX = { docs: [], actif: 0, panne: false, occupe: false, fichiers: {}, disque: {}, erreurs: [], modaux: 0, luts: 0 };
  let nid = 100, modal = 0, susp = null;
  const doit = () => { if (!modal) throw new Error('hors executeAsModal'); };
  const copie = L => L.map(l => ({ ...l, enfants: l.enfants ? copie(l.enfants) : null }));
  const trouve = (L, id, p = null) => { for (let i = 0; i < L.length; i++) { if (L[i].id === id) return { L, i, l: L[i], p }; if (L[i].enfants) { const r = trouve(L[i].enfants, id, L[i]); if (r) return r; } } return null; };
  class Doc {
    constructor(o) { Object.assign(this, { bitsPerChannel: 'bitDepth' + o.bits, mode: o.mode || 'RGBColorMode', width: o.W, height: o.H, colorProfileName: o.profil, title: o.nom, path: o.chemin || '', id: ++nid, base: o, sel: o.sel || null });
      this.arbre = [{ id: ++nid, name: 'Fond', kind: 'pixel', visible: true, px: o.px, c: o.c || 3 }]; this.sele = [this.arbre[0].id]; this.hist = [{ id: ++nid, name: 'Ouvrir', arbre: copie(this.arbre) }]; this.hi = 0; }
    pousse(name) { this.hist = this.hist.slice(0, this.hi + 1); this.hist.push({ id: ++nid, name, arbre: copie(this.arbre) }); this.hi++; }
    touche(name) { doit(); if (!susp) this.pousse(name); }
    enveloppe(l) { const d = this; return { get id() { return l.id; }, get name() { return l.name; }, set name(v) { doit(); l.name = v; }, get visible() { return l.visible; }, set visible(v) { doit(); l.visible = v; }, get layers() { return l.enfants ? l.enfants.map(x => d.enveloppe(x)) : undefined; },
      get parent() { const r = trouve(d.arbre, l.id); return r && r.p ? d.enveloppe(r.p) : null; },
      async move(rel, ou) { doit(); const a = trouve(d.arbre, l.id); a.L.splice(a.i, 1); const b = trouve(d.arbre, rel.id); if (ou === 'placeInside') b.l.enfants.unshift(l); else if (ou === 'placeBefore') b.L.splice(b.i, 0, l); else throw new Error('placement'); d.touche('Déplacer'); } }; }
    get layers() { return this.arbre.map(l => this.enveloppe(l)); }
    get activeLayers() { return this.sele.map(id => trouve(this.arbre, id)).filter(Boolean).map(r => this.enveloppe(r.l)); }
    get selection() { return { bounds: this.sel }; }
    get activeHistoryState() { return this.hist[this.hi]; }
    set activeHistoryState(h) { doit(); if (susp) throw new Error('historique suspendu'); const i = this.hist.indexOf(h); if (i < 0) throw new Error('étape disparue'); this.hi = i; this.arbre = copie(h.arbre); }
    ajoute(l) { const r = trouve(this.arbre, this.sele[0]); r ? r.L.splice(r.i, 0, l) : this.arbre.unshift(l); this.sele = [l.id]; this.touche('Créer ' + l.name); return this.enveloppe(l); }
    async createLayerGroup(o) { doit(); return this.ajoute({ id: ++nid, name: o.name, kind: 'group', visible: true, enfants: [] }); }
    async createPixelLayer(o) { doit(); return this.ajoute({ id: ++nid, name: o.name, kind: 'pixel', visible: true, px: null }); }
    /* L'image telle qu'on la voit */
    composite() {
      const { W, H } = this.base, m = this.bitsPerChannel === 'bitDepth16' ? 32768 : 255, c = this.arbre[this.arbre.length - 1].c || 3, out = new (m > 255 ? Uint16Array : Uint8Array)(W * H * c);
      const pose = (L, masque) => { for (let i = L.length - 1; i >= 0; i--) { const l = L[i]; if (!l.visible) continue;
        if (l.enfants) { pose(l.enfants, l.masque || masque); continue; }
        if (l.lut) { const t = l.lut, p = [0, 0, 0]; for (let k = 0; k < W * H; k++) { if (masque && !dedans(masque, k, W)) continue; const o = k * c; lisLut(t, out[o] / m, out[o + 1] / m, out[o + 2] / m, p); for (let j = 0; j < 3; j++) out[o + j] = Math.round(p[j] * m); } }
        else if (l.px) { const lc = l.c || 3; for (let k = 0; k < W * H; k++) { if (masque && !dedans(masque, k, W)) continue; for (let j = 0; j < 3; j++) out[k * c + j] = l.px[k * lc + j]; if (c === 4 && lc === 4) out[k * 4 + 3] = l.px[k * 4 + 3]; } } } };
      pose(this.arbre, null); return out;
    }
  }
  const dedans = (s, k, W) => { const x = k % W, y = (k - x) / W; return x >= s.left && x < s.right && y >= s.top && y < s.bottom; };
  function lisIcc(b64) {
    const s = atob(b64), u = Uint8Array.from(s, x => x.charCodeAt(0)), d = new DataView(u.buffer), n = d.getUint32(128); if (d.getUint32(0) !== u.length || s.slice(12, 24) !== 'linkRGB RGB ') throw new Error('profil illisible');
    for (let i = 0; i < n; i++) if (s.substr(132 + i * 12, 4) === 'D2B0') { const o = d.getUint32(136 + i * 12) + 24, N = u[o + 12], v = new Float32Array(N ** 3 * 3); for (let k = 0; k < v.length; k++) v[k] = d.getFloat32(o + 28 + k * 4); return { N, v, id: s.slice(84, 100) }; }
    throw new Error('pas de D2B0');
  }
  function lisLut({ N, v }, r, g, b, p) { const q = [r, g, b].map(x => Math.min(1, x) * (N - 1)), i = q.map(x => Math.min(N - 2, Math.floor(x))), f = q.map((x, k) => x - i[k]); p[0] = p[1] = p[2] = 0;
    for (let a = 0; a < 8; a++) { const A = a & 1, B = a >> 1 & 1, C = a >> 2, w = (A ? f[0] : 1 - f[0]) * (B ? f[1] : 1 - f[1]) * (C ? f[2] : 1 - f[2]), o = (((i[0] + A) * N + i[1] + B) * N + i[2] + C) * 3; for (let j = 0; j < 3; j++) p[j] += w * v[o + j]; } }
  const app = { get documents() { return F.docs; }, get activeDocument() { return F.docs.find(d => d.id === F.actif); } };
  const core = { executeAsModal: async (fn, o) => {
    if (F.occupe) throw Object.assign(new Error('host is in a modal state'), { number: 9 }); if (modal) throw new Error('modal imbriqué'); if (!o || !o.commandName) throw new Error('commandName');
    modal++; F.modaux++; try { await new Promise(r => setTimeout(r, F.lent || 5)); return await fn({ hostControl: {
      suspendHistory: async ({ documentID, name }) => { const d = F.docs.find(x => x.id === documentID); if (susp) throw new Error('déjà suspendu'); susp = { d, name, arbre: copie(d.arbre), sele: d.sele }; return susp; },
      resumeHistory: async (s, garde) => { susp = null; if (garde === false) { s.d.arbre = s.arbre; s.d.sele = s.sele; F.retours = (F.retours || 0) + 1; } else s.d.pousse(s.name); } } }); }
    catch (e) { F.erreurs.push(String(e.message || e)); throw e; } finally { modal--; susp = null; } } };
  const imaging = {
    getPixels: async o => { doit(); const d = F.docs.find(x => x.id === o.documentID), { W, H, vide } = d.base, c = d.arbre[d.arbre.length - 1].c || 3, px = d.composite(); F.lus = (F.lus || 0) + 1;
      const w = o.targetSize ? o.targetSize.width : W, h = o.targetSize ? o.targetSize.height : H, b = vide || { left: 0, top: 0, right: W, bottom: H }, k = w / W, x0 = Math.round(b.left * k), y0 = Math.round(b.top * k), rw = Math.round(b.right * k) - x0, rh = Math.round(b.bottom * k) - y0, out = new px.constructor(rw * rh * c);
      for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) { const s = (Math.min(H - 1, Math.floor((y + y0 + .5) / k)) * W + Math.min(W - 1, Math.floor((x + x0 + .5) / k))) * c; for (let j = 0; j < c; j++) out[(y * rw + x) * c + j] = px[s + j]; }
      return { sourceBounds: b, imageData: { width: rw, height: rh, components: c, getData: async () => out, dispose() {} } }; },
    createImageDataFromBuffer: async (px, o) => { if (px.length !== o.width * o.height * o.components) throw new Error('taille du tampon'); return { px, ...o, dispose() {} }; },
    putPixels: async o => { doit(); const d = F.docs.find(x => x.id === o.documentID), l = trouve(d.arbre, o.layerID).l; if (l.kind !== 'pixel') throw new Error('pas un calque de pixels'); if ((o.imageData.px.BYTES_PER_ELEMENT === 2) !== (d.bitsPerChannel === 'bitDepth16')) throw new Error('profondeur'); l.px = o.imageData.px; l.c = o.imageData.components; l.profil = o.imageData.colorProfile; d.touche('Pixels'); }
  };
  const batchPlay = async L => { const d = app.activeDocument, out = []; for (const c of L) { doit();
    if (c._obj === 'select') { if (!trouve(d.arbre, c._target[0]._id)) { out.push({ _obj: 'error', message: 'calque absent' }); continue; } d.sele = [c._target[0]._id]; }
    else if (c._obj === 'make' && c.using && c.using._obj === 'adjustmentLayer') { if (d.sel) d.sel = null; d.ajoute({ id: ++nid, name: c.using.name, kind: 'colorLookup', visible: true }); }
    else if (c._obj === 'make' && c.using && c.using._value === 'revealSelection') { trouve(d.arbre, d.sele[0]).l.masque = d.sel; d.sel = null; d.touche('Masque'); }
    else if (c._obj === 'set') { const l = trouve(d.arbre, d.sele[0]).l; if (F.panne || l.kind !== 'colorLookup') { out.push({ _obj: 'error', message: 'commande indisponible' }); continue; } l.lut = lisIcc(c.to.profile._data); F.icc = c.to.profile._data; F.luts++; d.touche('Consultation'); }
    else if (c._obj === 'get') { const l = trouve(d.arbre, c._target[1]._id).l; out.push({ adjustment: [{ _obj: 'colorLookup', profile: l.lut ? {} : undefined }] }); continue; }
    else { out.push({ _obj: 'error', message: 'inconnu ' + c._obj }); continue; } out.push({}); } return out; };
  const fichier = nom => ({ name: nom, read: async o => o && o.format === 'bin' ? F.fichiers[nom].buffer.slice(0) : F.disque[nom], write: async (t, o) => { if (o && o.format === 'bin') F.fichiers[nom] = new Uint8Array(t.slice(0)); else F.disque[nom] = t; } });
  const lfs = { getDataFolder: async () => ({ createFile: async n => fichier(n), getEntry: async n => { if (!(n in F.disque)) throw new Error('absent'); return fichier(n); } }),
    getFileForOpening: async o => { F.types = o.types; return F.choix ? fichier(F.choix) : null; }, getFileForSaving: async n => F.refus ? null : fichier(n) };
  window.require = n => n === 'photoshop' ? { app, core, imaging, action: { batchPlay }, constants: { DocumentMode: { RGB: 'RGBColorMode' }, BitsPerChannelType: { EIGHT: 'bitDepth8', SIXTEEN: 'bitDepth16', THIRTYTWO: 'bitDepth32' }, ElementPlacement: { PLACEINSIDE: 'placeInside', PLACEBEFORE: 'placeBefore' } } } : { storage: { localFileSystem: lfs, formats: { binary: 'bin', utf8: 'txt' } } };
  /* Une image de synthèse : dégradés, tons de peau, aplats saturés, lumières vives */
  F.image = (W, H, bits, c = 3) => { const m = bits === 16 ? 32768 : 255, px = new (bits === 16 ? Uint16Array : Uint8Array)(W * H * c);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const u = x / W, v = y / H, h = u * 6, s = .15 + .7 * Math.abs(Math.sin(v * 9)), l = Math.min(1, .03 + v * 1.02), o = (y * W + x) * c, k = n => { const a = (n + h) % 6; return l * (1 - s * Math.max(0, Math.min(1, Math.min(a, 4 - a)))); };
      let p = [k(5), k(3), k(1)]; const dx = u - .7, dy = v - .35; if (dx * dx + dy * dy < .004) p = [1, .97, .9]; if (u < .3 && v > .4 && v < .7) p = [.72 - .3 * u, .5 - .3 * u, .4 - .3 * u];
      for (let j = 0; j < 3; j++) px[o + j] = Math.round(p[j] * m); if (c === 4) px[o + 3] = u < .5 ? m : Math.round(m * v); } return px; };
  F.ouvre = o => { const d = new Doc({ profil: 'sRGB IEC61966-2.1', nom: 'photo.tif', bits: 16, ...o, px: o.px || F.image(o.W, o.H, o.bits || 16, o.c) }); F.docs.push(d); F.actif = d.id; return d.id; };
  F.doc = id => F.docs.find(d => d.id === (id || F.actif));
  F.dans = async fn => { modal++; try { return await fn(); } finally { modal--; } };
  /* <webview> : une page à part, qui ne parle qu'en texte */
  addEventListener('DOMContentLoaded', () => {}); const w = document.querySelector('webview'), f = document.createElement('iframe'); f.id = w.id; f.src = w.getAttribute('src').replace('plugin:/', ''); f.style.cssText = 'width:100%;height:100%;border:0;display:block'; f.postMessage = s => { if (typeof s !== 'string') throw new Error('texte seulement'); setTimeout(() => f.contentWindow.dispatchEvent(new f.contentWindow.MessageEvent('message', { data: s }))); }; w.replaceWith(f);
})();

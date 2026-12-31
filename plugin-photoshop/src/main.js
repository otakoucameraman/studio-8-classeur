// Sixtine Studio 8 dans Photoshop. Les outils Looks tournent dans la page (page.html) ; ce fichier-ci agit sur le document ouvert :
//  - la couleur est un vrai calque de réglage « Consultation de couleurs », mis à jour pendant qu'on règle ;
//  - grain, lueur, diffusion, objectif… sont un calque de pixels calculé en pleine définition ;
//  - les deux vivent dans un groupe « Sixtine Studio 8 » : la photo n'est jamais modifiée.
const { app, core, action, imaging, constants } = require('photoshop');
const lfs = require('uxp').storage.localFileSystem, formats = require('uxp').storage.formats;
const GROUPE = 'Sixtine Studio 8', COULEUR = 'Couleur (Looks)', EFFETS = 'Grain et effets (Looks)';
const vue = document.getElementById('vue'), mot = document.getElementById('mot');

/* ---------- Journal : s'il y a un souci, il dit où ça s'est arrêté ---------- */
let lignes = [];
async function ecrire(nom, texte) { const d = await lfs.getDataFolder(), f = await d.createFile(nom, { overwrite: true }); await f.write(texte); }
async function lireTexte(nom) { try { const d = await lfs.getDataFolder(), f = await d.getEntry(nom); return await f.read(); } catch (e) { return ''; } }
function log(t) { lignes.push(new Date().toISOString() + '  ' + t); lignes = lignes.slice(-300); ecrire('journal.txt', lignes.join('\n')).catch(() => {}); }

/* ---------- Le document ---------- */
const liste = x => Array.from(x || []); // les collections de Photoshop ne sont pas de vrais tableaux
const docDe = id => { const d = liste(app.documents).find(x => x.id === id); if (!d) throw new Error('La photo a été fermée.'); return d; };
const bitsDe = d => { const b = d.bitsPerChannel, B = constants.BitsPerChannelType; return b === B.EIGHT ? 8 : b === B.SIXTEEN ? 16 : b === B.THIRTYTWO ? 32 : 0; };
const profilDe = d => { try { return d.colorProfileName || ''; } catch (e) { return ''; } };
function decrire() {
  const d = app.documents.length ? app.activeDocument : null; if (!d) return null;
  let chemin = ''; try { chemin = String(d.path || ''); } catch (e) {}
  const i = { id: d.id, nom: d.title || d.name, chemin, W: Math.round(d.width), H: Math.round(d.height), bits: bitsDe(d), profil: profilDe(d), groupe: !!groupe(d) };
  if (d.mode !== constants.DocumentMode.RGB) i.refus = 'Cette photo n\'est pas en RVB. Dans Photoshop : Image › Mode › Couleurs RVB.';
  else if (i.bits !== 8 && i.bits !== 16) i.refus = 'Cette photo est en 32 bits. Dans Photoshop : Image › Mode › 16 bits par couche.';
  return i;
}
const groupe = d => liste(d.layers).find(l => l.name === GROUPE && l.layers) || null;
const enfant = (d, nom) => { const g = groupe(d); return (g && liste(g.layers).find(l => l.name === nom)) || liste(d.layers).find(l => l.name === nom) || null; };
async function jouer(L) {
  const r = await action.batchPlay(L, {}), e = r && r.find(x => x && x._obj === 'error');
  if (e) throw new Error(e.message || 'Photoshop a refusé (' + e.result + ')'); return r;
}
/* Tout ce qui touche au document passe ici, l'un après l'autre. etape : une seule ligne dans l'historique ; false : le document est remis comme avant ;
   null : rien dans l'historique. pre : fait juste avant, hors de cette étape */
let file = Promise.resolve(), nous = 0; const vu = { doc: 0, hist: 0 };
const etat = d => { try { return d.activeHistoryState; } catch (e) { return null; } }, marquer = d => { const h = etat(d); vu.doc = d.id; vu.hist = h ? h.id : 0; };
function modal(d, etape, fn, pre) {
  nous++;
  const p = file.then(() => core.executeAsModal(async ctx => {
    if (pre) await pre();
    let s = null, ok = false;
    try { if (etape !== null) s = await ctx.hostControl.suspendHistory({ documentID: d.id, name: etape || GROUPE }); const r = await fn(); ok = true; return r; }
    finally { if (s) await ctx.hostControl.resumeHistory(s, ok && etape !== false); }
  }, { commandName: etape || GROUPE })).then(r => { marquer(d); nous--; return r; }, e => {
    marquer(d); nous--;
    if (e && e.number === 9) { const x = new Error('Photoshop est occupé : terminez l\'action en cours (transformation, recadrage, fenêtre ouverte).'); x.occupe = true; throw x; }
    throw e;
  });
  file = p.catch(() => {}); return p;
}
const activer = l => jouer([{ _obj: 'select', _target: [{ _ref: 'layer', _id: l.id }], makeVisible: false, layerID: [l.id] }]);
/* Le groupe : créé tout en haut ; une sélection en cours devient son masque, comme pour un calque de réglage */
async function groupePret(d) {
  let g = groupe(d); if (g) return g;
  let sel = false; try { sel = !!d.selection.bounds; } catch (e) {}
  const haut = d.layers[0];
  g = await d.createLayerGroup({ name: GROUPE }); if (g.name !== GROUPE) g.name = GROUPE;
  if (d.layers[0].id !== g.id && haut) await g.move(haut, constants.ElementPlacement.PLACEBEFORE);
  if (sel) { await activer(g); await jouer([{ _obj: 'make', new: { _class: 'channel' }, at: { _ref: 'channel', _enum: 'channel', _value: 'mask' }, using: { _enum: 'userMaskEnabled', _value: 'revealSelection' } }]); }
  return g;
}
async function dansGroupe(g, l) { try { if (!l.parent || l.parent.id !== g.id) await l.move(g, constants.ElementPlacement.PLACEINSIDE); } catch (e) { log('rangement dans le groupe : ' + (e.message || e)); } }

/* ---------- Lire la photo, sans nos calques ni ce qui est posé au-dessus ---------- */
let src = null;
async function source(d, max) {
  const W = Math.round(d.width), H = Math.round(d.height), k = max ? Math.min(1, max / Math.max(W, H)) : 1, w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k)), bits = bitsDe(d);
  src = null;
  const i = liste(d.layers).findIndex(l => l.name === GROUPE), caches = i < 0 ? [] : liste(d.layers).slice(0, i + 1).filter(l => l.visible);
  await modal(d, caches.length ? false : null, async () => {
    try {
      for (const l of caches) l.visible = false;
      const o = { documentID: d.id, sourceBounds: { left: 0, top: 0, right: W, bottom: H }, colorSpace: 'RGB' }; if (k < 1) o.targetSize = { width: w, height: h };
      const r = await imaging.getPixels(o), im = r.imageData, c = im.components, px = await im.getData({ chunky: true }), sb = r.sourceBounds || o.sourceBounds;
      const b16 = px.BYTES_PER_ELEMENT === 2, x0 = Math.round(sb.left * k), y0 = Math.round(sb.top * k), rw = im.width, rh = im.height;
      let plein = px; // un document en partie vide rend une image plus petite : elle est remise à sa place
      if (rw !== w || rh !== h || x0 || y0) { plein = b16 ? new Uint16Array(w * h * c) : new Uint8Array(w * h * c);
        for (let y = 0; y < rh && y + y0 < h; y++) if (y + y0 >= 0) plein.set(px.subarray(y * rw * c, (y * rw + Math.min(rw, w - x0)) * c), ((y + y0) * w + x0) * c); }
      src = { w, h, c, px: plein, b16 }; im.dispose();
    } finally { for (const l of caches) try { l.visible = true; } catch (e) {} }
  });
  return { w, h, c: src.c, bits, max: src.b16 ? 32768 : 255 };
}

/* ---------- Agir sur la photo ---------- */
/* Tant que dure un même geste (un curseur qu'on fait glisser), chaque mise à jour remplace la précédente : une seule étape à annuler */
let geste = { suite: -1, doc: 0, base: null, fin: 0 };
async function agir(d, suite, etape, fn) {
  let base = null, neuf = false;
  await modal(d, etape, async () => { neuf = await fn(); }, async () => {
    const h = etat(d);
    if (h && geste.base && geste.suite === suite && geste.doc === d.id && h.id === geste.fin) { try { d.activeHistoryState = geste.base; base = geste.base; return; } catch (e) { log('historique : ' + (e.message || e)); } }
    base = h;
  });
  const h = etat(d); geste = { suite, doc: d.id, base: neuf ? h : base, fin: h ? h.id : 0 };
}
/* La couleur : calque de réglage natif « Consultation de couleurs » */
const couleur = (d, q, icc) => agir(d, q.suite, 'Looks : couleur', async () => {
  const g = await groupePret(d); let l = enfant(d, COULEUR), neuf = false;
  if (!l) { neuf = true; await activer(g);
    await jouer([{ _obj: 'make', _target: [{ _ref: 'adjustmentLayer' }], using: { _obj: 'adjustmentLayer', name: COULEUR, type: { _class: 'colorLookup' } } }]);
    l = d.activeLayers[0]; if (!l || l.id === g.id) throw new Error('Le calque de couleur n\'a pas été créé.'); if (l.name !== COULEUR) l.name = COULEUR; await dansGroupe(g, l); }
  await activer(l);
  await jouer([{ _obj: 'set', _target: [{ _ref: 'adjustmentLayer', _enum: 'ordinal', _value: 'targetEnum' }], to: { _obj: 'colorLookup', lookupType: { _enum: 'colorLookupType', _value: '3DLUT' }, name: GROUPE, profile: { _rawData: 'base64', _data: icc } } }]);
  if (neuf) { const r = await jouer([{ _obj: 'get', _target: [{ _property: 'adjustment' }, { _ref: 'layer', _id: l.id }] }]), a = r[0] && r[0].adjustment && r[0].adjustment[0];
    if (a && !a.profile && !a.LUT3DFileData && !a.lookupType) throw new Error('Photoshop n\'a pas gardé la couleur.'); }
  const e = enfant(d, EFFETS); if (e) e.visible = false; l.visible = true; g.visible = true; return neuf;
});
/* Grain, lueur, objectif… : la photo entière, calculée par la page, sur un calque de pixels */
let rendu = null;
const effets = (d, q) => { const R = rendu; rendu = null; return agir(d, q.suite, 'Looks : grain et effets', async () => {
  const g = await groupePret(d); let l = enfant(d, EFFETS), neuf = false;
  if (!l) { neuf = true; await activer(g); l = d.createPixelLayer ? await d.createPixelLayer({ name: EFFETS }) : await d.createLayer({ name: EFFETS }); await dansGroupe(g, l); }
  const o = { width: R.w, height: R.h, components: R.c, chunky: true, colorSpace: 'RGB' }, pr = profilDe(d); if (pr) o.colorProfile = pr;
  const im = await imaging.createImageDataFromBuffer(R.px, o);
  try { await imaging.putPixels({ documentID: d.id, layerID: l.id, imageData: im, replace: true, targetBounds: { left: 0, top: 0 } }); } finally { im.dispose(); }
  const c = enfant(d, COULEUR); if (c) c.visible = false; l.visible = true; g.visible = true; return neuf;
}); };
const montrer = (d, on) => { const g = groupe(d); return g && g.visible !== on ? modal(d, null, async () => { g.visible = on; }) : null; };

/* ---------- Ce que la page demande ---------- */
const FAIRE = {
  depart: async () => { mot.style.display = 'none'; pret = true; const doc = suivre(true); return { doc, data: await lireTexte('looks.json') }; },
  garde: async (q, data) => { await ecrire('looks.json', data); return {}; },
  journal: async q => { log('page : ' + q.t); return {}; },
  source: async q => ({ i: await source(docDe(q.doc), q.max) }),
  bande: async q => { if (!src) throw new Error('La photo a changé pendant la lecture.'); const p = src.w * src.c, u = src.px.subarray(q.y * p, (q.y + q.n) * p); return { data: vers64(new Uint8Array(u.buffer, u.byteOffset, u.byteLength)) }; },
  lu: async q => { // la page a tout reçu ; seule la transparence est encore utile
    let alpha = null; if (src && src.c === 4 && q.plein) { alpha = src.b16 ? new Uint16Array(src.w * src.h) : new Uint8Array(src.w * src.h); for (let i = 0; i < alpha.length; i++) alpha[i] = src.px[i * 4 + 3]; }
    if (q.plein) alphaDe = { doc: q.doc, a: alpha }; src = null; return {}; },
  couleur: async (q, data) => { await couleur(docDe(q.doc), q, data); return {}; },
  debut: async q => { const c = alphaDe.doc === q.doc && alphaDe.a && alphaDe.a.length === q.w * q.h ? 4 : 3; rendu = { w: q.w, h: q.h, c, px: q.bits === 16 ? new Uint16Array(q.w * q.h * c) : new Uint8Array(q.w * q.h * c) }; return {}; },
  rendu: async (q, data) => { const R = rendu; if (!R) throw new Error('Calcul interrompu.'); const u = de64(data), v = R.px.BYTES_PER_ELEMENT === 2 ? new Uint16Array(u.buffer, 0, u.length >> 1) : u;
    if (R.c === 3) R.px.set(v, q.y * R.w * 3); else for (let i = 0, o = q.y * R.w, n = v.length / 3; i < n; i++, o++) { R.px[o * 4] = v[i * 3]; R.px[o * 4 + 1] = v[i * 3 + 1]; R.px[o * 4 + 2] = v[i * 3 + 2]; R.px[o * 4 + 3] = alphaDe.a[o]; }
    return {}; },
  effets: async q => { await effets(docDe(q.doc), q); return {}; },
  montrer: async q => { await montrer(docDe(q.doc), !!q.on); return {}; },
  ouvrir: async q => { const f = await lfs.getFileForOpening({ types: q.types }); return f ? { nom: f.name, data: vers64(new Uint8Array(await f.read({ format: formats.binary }))) } : {}; },
  enregistrer: async (q, data) => { const f = await lfs.getFileForSaving(q.nom); if (!f) return {}; await f.write(de64(data).buffer, { format: formats.binary }); return { nom: f.name }; }
};
let pret = false, alphaDe = { doc: 0, a: null }, dernier = '';
const envoyer = (o, data) => vue.postMessage(JSON.stringify(o) + '\n' + (data || ''));
window.addEventListener('message', async e => {
  if (typeof e.data !== 'string') return;
  const i = e.data.indexOf('\n'); let q; try { q = JSON.parse(i < 0 ? e.data : e.data.slice(0, i)); } catch (x) { return; }
  if (!q || !Object.prototype.hasOwnProperty.call(FAIRE, q.q)) return;
  try { const { data, ...r } = await FAIRE[q.q](q, i < 0 ? '' : e.data.slice(i + 1)); envoyer({ id: q.id, ...r }, data); }
  catch (x) { const m = String((x && x.message) || x); if (!x.occupe) log(q.q + ' : ' + m); envoyer({ id: q.id, err: m, occupe: !!(x && x.occupe) }); }
});
/* Quelle photo est devant, et a-t-elle été retouchée depuis la dernière lecture ? */
function suivre(force) {
  let i = null; try { i = decrire(); } catch (e) { return null; }
  const { groupe: g, ...k } = i || {}, cle = JSON.stringify(k);
  if (cle !== dernier || force) { dernier = cle; if (i) marquer(docDe(i.id)); if (!force) envoyer({ ev: 'doc', doc: i }); return i; }
  if (i && !nous) { const h = etat(docDe(i.id)); if (h && (h.id !== vu.hist || i.id !== vu.doc)) { marquer(docDe(i.id)); envoyer({ ev: 'retouche', doc: i.id }); } }
  return i;
}
setInterval(() => { if (pret && !nous) suivre(false); }, 800);
setTimeout(() => { if (!pret) { mot.textContent = 'Les outils Looks ne se sont pas ouverts. Fermez ce panneau puis rouvrez-le (Modules externes › Sixtine Studio 8). Il faut Photoshop 2025 ou plus récent.'; log('la page ne répond pas'); } }, 20000);

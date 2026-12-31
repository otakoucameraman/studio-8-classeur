/* Looks dans Photoshop : ce qu'on règle ici se pose sur la photo ouverte (voir main.js). */
window.s8emb = true;
(() => {
  const D = S8PS.demander, MOTS = 'Ouvrez une photo dans Photoshop : les réglages s\'y posent directement.';
  const PS = { doc: null, tour: 0, vu: '', chg: 0, suite: 0, sc: 0, appui: false, attend: 0, occ: false, aFaire: false, aRendre: false, mode: 'off', lut: '', cle: '', natif: true, plein: null, relu: null };
  const jour = t => { console.warn(t); D({ q: 'journal', t: String(t) }).catch(() => {}); };

  /* ---------- Barre du haut ---------- */
  const bar = el('div'), nomE = el('b'), dit = el('span'), relire = el('button', null, '↻ Relire'), vueB = el('button', null, 'Aperçu'), voile = el('div');
  bar.id = 'psBar'; dit.id = 'psDit'; voile.id = 'psVoile'; relire.hidden = true; relire.id = 'psRelire'; vueB.id = 'psVue';
  relire.title = 'La photo a changé sous le look : la relire et refaire le calcul'; vueB.title = 'Montrer la photo dans ce panneau (pipette, position des effets)';
  const lg = el('div', 'n'); lg.append(nomE, dit); bar.append(lg, relire, vueB); document.body.prepend(bar); document.body.append(voile);
  const dire = t => { dit.textContent = t; };
  vueB.onclick = () => vueB.classList.toggle('on', document.body.classList.toggle('vue'));

  /* ---------- Fichiers : Photoshop ouvre et enregistre à la place du navigateur ---------- */
  document.addEventListener('click', e => {
    const f = e.target; if (!f || f.tagName !== 'INPUT' || f.type !== 'file') return; e.preventDefault(); e.stopImmediatePropagation();
    const types = [...new Set((f.accept || '').split(',').map(s => s.trim()).filter(s => s[0] === '.').map(s => s.slice(1)))];
    D({ q: 'ouvrir', types: types.length ? types : ['*'] }).then(r => { if (!r.nom) return; const t = new DataTransfer(); t.items.add(new File([de64(r.data)], r.nom)); f.files = t.files; f.dispatchEvent(new Event('change', { bubbles: true })); }).catch(x => toast(x.message));
  }, true);
  download = async (blob, nom) => { const r = await D({ q: 'enregistrer', nom }, vers64(new Uint8Array(await blob.arrayBuffer()))); if (r.nom) toast('Enregistré : ' + r.nom, true); };

  /* ---------- Lire la photo ---------- */
  async function lire(doc, max, ici) { // ici() : faux si une autre photo est passée devant
    const { i } = await D({ q: 'source', doc: doc.id, max }), ps = Math.max(1, Math.floor(1.5e6 / i.w)), space = PS.space, trc = SPACES[space].trc, T = new Uint16Array(i.max + 1);
    for (let v = 0; v <= i.max; v++) T[v] = toHalf(trcDecode(v / i.max, trc));
    const data = new Uint16Array(i.w * i.h * 3);
    for (let y = 0; y < i.h; y += ps) {
      const n = Math.min(ps, i.h - y), u = de64((await D({ q: 'bande', y, n })).data), v = i.max > 255 ? new Uint16Array(u.buffer, 0, u.length >> 1) : u;
      if (!ici()) return null;
      for (let p = 0, o = y * i.w * 3, e = i.w * n * i.c; p < e; p += i.c) { data[o++] = T[Math.min(i.max, v[p])]; data[o++] = T[Math.min(i.max, v[p + 1])]; data[o++] = T[Math.min(i.max, v[p + 2])]; }
      if (!max) dire('Lecture de la photo… ' + Math.round((y + n) / i.h * 100) + ' %');
    }
    await D({ q: 'lu', doc: doc.id, plein: !max });
    return { W: i.w, H: i.h, data, space, icc: null, dpi: 72, bits: i.bits, fmt: 'Photoshop', note: '', name: doc.nom };
  }

  /* ---------- Une photo passe devant ---------- */
  const parDoc = new Map(), CLE = 's8ps.docs', memoire = () => { try { return JSON.parse(localStorage.getItem(CLE) || '{}') || {}; } catch (e) { return {}; } };
  const range = () => { if (!PS.doc) return; const st = JSON.stringify(state); parDoc.set(PS.doc.id, st);
    if (!/[\\/]/.test(PS.doc.chemin || '')) return; const m = memoire(); m[PS.doc.chemin] = { t: Date.now(), s: JSON.parse(st) };
    Object.keys(m).sort((a, b) => m[b].t - m[a].t).slice(200).forEach(k => delete m[k]); localStorage.setItem(CLE, JSON.stringify(m)); };
  async function devant(doc) {
    const tour = ++PS.tour; if (PS.range) { clearTimeout(PS.range); PS.range = 0; range(); }
    PS.doc = null; PS.plein = null; PS.aFaire = PS.aRendre = false; relire.hidden = true;
    const stop = !doc ? MOTS : doc.refus; voile.textContent = stop || ''; document.body.classList.toggle('sans', !!stop);
    nomE.textContent = doc ? doc.nom : ''; if (stop) { dire(''); return; }
    dire('Lecture…'); const sp = iccSpace(new TextEncoder().encode(doc.profil || 'sRGB')); PS.space = SPACES[sp] ? sp : 'srgb';
    try {
      const im = await lire(doc, 1600, () => tour === PS.tour); if (!im || tour !== PS.tour) return;
      setImage(im); const m = memoire()[doc.chemin], s = parDoc.get(doc.id);
      state = sanitize(s ? JSON.parse(s) : m ? m.s : clone(NEUTRAL)); histMute = true; syncUI(); changed(); histMute = false; hist = []; hi = -1; histPush();
      Object.assign(PS, { doc, vu: JSON.stringify(state), mode: doc.groupe ? 'la' : 'off', lut: '', attend: 0 });
      dire(doc.groupe && !s && !m ? 'Un look est déjà posé : régler le remplace.' : SPACES[sp] ? 'Prêt' : 'Prêt (profil « ' + doc.profil + ' » lu comme du sRGB)');
    } catch (e) { if (tour !== PS.tour) return; jour('lecture : ' + e.message); dire(e.message); if (e.occupe) setTimeout(() => { if (tour === PS.tour) devant(doc); }, 1500); }
  }
  S8PS.evenement = r => {
    if (r.ev === 'doc') devant(r.doc);
    else if (r.ev === 'retouche' && PS.doc && r.doc === PS.doc.id) { PS.lut = ''; PS.plein = null; relire.hidden = false; }
  };
  relire.onclick = async () => { const doc = PS.doc; if (!doc || PS.occ) return; PS.occ = true; relire.hidden = true;
    try { const im = await lire(doc, 1600, () => PS.doc === doc); if (im) { const st = state; setImage(im); state = st; PS.plein = null; if (PS.mode !== 'off') PS.aFaire = true; } } catch (e) { relire.hidden = false; dire(e.message); } finally { PS.occ = false; } };

  /* ---------- Ce qu'il faut poser ---------- */
  const SPAT = ['lens', 'prism', 'diff', 'glow', 'hal', 'grain', 'net', 'dmg'];
  const teinte = () => { const st = LUT_SPATIAL(state); if (st.chain) st.chain.nodes = st.chain.nodes.map(n => n.st ? Object.assign({}, n, { st: LUT_SPATIAL(n.st) }) : n); return st; };
  const garder = A => { const ks = noMask(A) || A.map((n, k) => k); return [ks.map(k => A[k]), ks]; };
  const rien = L => L.every(s => Object.keys(s).every(k => k === 'vid' || k === 'zone' || !(s[k] && s[k].on)));
  const nfit = ks => ks.map(k => Object.assign({ g: 1, refU: null, m: null }, cur.nfit && cur.nfit[k], { key: '' }));
  /* La couleur du look, en table 33 × 33 × 33 dans le profil de la photo, calculée par le moteur de Looks */
  function table(N) {
    const [L, ks] = garder(nodeStates(teinte())), W = N * N, H = N, f = new Float32Array(W * H * 3), trc = SPACES[cur.space].trc;
    for (let b = 0, o = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) { f[o++] = trcDecode(r / (N - 1), trc); f[o++] = trcDecode(g / (N - 1), trc); f[o++] = trcDecode(b / (N - 1), trc); }
    const img = { W, H, name: 'LUT', space: cur.space, lockG: 1, _ls: [], it: null, nfit: nfit(ks) }; img.pv = Object.assign(mkSet(W, H, texFromFloat(W, H, f)), { k: 1 });
    try {
      const S = chainRun(img, img.pv, L, false, true), out = rt(img.pv, 'lut', W, H);
      draw(img.pv, S, out, [0, 0, W, H], { uA: [1 / W, 1 / H], uB: [0, 0], uLockG: img.nfit[L.length - 1].g || 1, uGrainRes: W, uOutMode: 1 });
      const px = relis(W, H), v = new Float32Array(N * N * N * 3), c = x => Math.min(1, Math.max(0, x));
      for (let r = 0, o = 0; r < N; r++) for (let g = 0; g < N; g++) for (let b = 0; b < N; b++) { const p = (b * W + g * N + r) * 4; v[o++] = c(px[p]); v[o++] = c(px[p + 1]); v[o++] = c(px[p + 2]); }
      return v;
    } finally { freeSet(img.pv); dirty = true; invalidate(); }
  }
  let moitie = false;
  function relis(w, h) { // selon la carte graphique, le flottant se lit en 32 ou en 16 bits, ou pas du tout
    if (!GLX.float) { const u = new Uint8Array(w * h * 4), f = new Float32Array(u.length); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, u); for (let i = 0; i < u.length; i++) f[i] = u[i] / 255; return f; }
    const f = new Float32Array(w * h * 4); if (!moitie) { while (gl.getError()); gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, f); if (!gl.getError()) return f; moitie = true; }
    const u = new Uint16Array(w * h * 4), t = halfTable(); gl.readPixels(0, 0, w, h, gl.RGBA, gl.HALF_FLOAT, u); if (gl.getError()) throw new Error('Cette carte graphique ne rend pas le calcul.'); for (let i = 0; i < u.length; i++) f[i] = t[u[i]]; return f;
  }

  async function appliquer() {
    const doc = PS.doc, suite = PS.sc, [L] = garder(nodeStates(state));
    if (rien(L)) { PS.aRendre = false; if (PS.mode !== 'off') { await D({ q: 'montrer', doc: doc.id, on: false }); PS.mode = 'off'; } dire('Rien à appliquer : la photo est d\'origine'); return; }
    const fx = !PS.natif || L.some(s => SPAT.some(k => s[k] && s[k].on));
    if (PS.natif) {
      const T = teinte(), [C, ks] = garder(nodeStates(T)), cle = JSON.stringify([C.map(s => [s.lock, ...Object.keys(s).filter(k => s[k] && s[k].on && k !== 'vid').map(k => [k, s[k]])]), nfit(ks).map(f => [f.g, f.bm || 0, f.refU])]); // seulement les outils allumés : bouger le grain ne renvoie pas la couleur
      PS.cle = cle; const inutile = fx && (cle === PS.lut ? PS.mode !== 'off' : rien(C) && PS.mode === 'off');
      if (!inutile && !(cle === PS.lut && PS.mode === 'lut')) {
        try { await D({ q: 'couleur', doc: doc.id, suite }, vers64(lienICC(33, table(33)))); if (PS.doc !== doc) return; PS.mode = 'lut'; PS.lut = cle; }
        catch (e) { if (e.occupe || PS.doc !== doc || /fermée/.test(e.message)) throw e; PS.natif = false; jour('calque de couleur refusé, passage en pixels : ' + e.message); PS.aRendre = true; dire('Calcul…'); return; }
      }
    }
    PS.aRendre = fx; dire(fx ? 'Couleur posée · effets à venir…' : 'Appliqué sur la photo');
  }

  /* La photo entière, avec tous ses effets, bande par bande ; un nouveau réglage arrête le calcul */
  async function rendre() {
    const doc = PS.doc, suite = PS.sc, vu = PS.vu, ici = () => PS.doc === doc && JSON.stringify(state) === vu && !PS.appui, t0 = performance.now();
    if (Math.max(doc.W, doc.H) > GLX.maxTex) throw new Error(`Photo trop grande pour les effets sur cette carte graphique (${GLX.maxTex} px au plus). La couleur, elle, est bien posée.`);
    if (!PS.plein) { const im = await lire(doc, 0, () => PS.doc === doc); if (!im) return false; PS.plein = im; if (!ici()) return false; }
    dire('Calcul des effets…'); const [L, ks] = garder(nodeStates(state)), W = PS.plein.W, H = PS.plein.H, img = Object.assign({}, PS.plein, { nfit: nfit(ks), lockG: 1, _ls: [] }), b16 = doc.bits === 16, m = b16 ? 32768 : 255;
    let set = null;
    try {
      while (gl.getError()); set = img.full = Object.assign(mkSet(W, H, texFromHalf(W, H, img.data)), { k: 0 });
      const S = chainRun(img, set, L, false, true); glCheck('effets'); const bh = Math.max(1, Math.min(H, Math.floor(1.5e6 / W)));
      await D({ q: 'debut', doc: doc.id, w: W, h: H, bits: doc.bits });
      for (let y = 0; y < H; y += bh) {
        const n = Math.min(bh, H - y), r = rt(set, 'bande', W, bh, !b16);
        draw(set, S, r, [0, 0, W, n], { uA: [1 / W, 1 / H], uB: [0, y / H], uLockG: img.nfit[L.length - 1].g, uGrainRes: Math.max(W, H), uOutMode: 1, uDither: b16 ? 0 : 1 });
        const o = b16 ? new Uint16Array(W * n * 3) : new Uint8Array(W * n * 3); let q = 0;
        if (b16) { const f = relis(W, n); for (let p = 0; p < f.length; p += 4) for (let k = 0; k < 3; k++) o[q++] = Math.min(m, Math.max(0, f[p + k] * m + .5)); }
        else { const u = new Uint8Array(W * n * 4); gl.readPixels(0, 0, W, n, gl.RGBA, gl.UNSIGNED_BYTE, u); for (let p = 0; p < u.length; p += 4) { o[q++] = u[p]; o[q++] = u[p + 1]; o[q++] = u[p + 2]; } }
        dirty = true; await D({ q: 'rendu', y }, vers64(new Uint8Array(o.buffer))); if (!ici()) return false;
        dire('Calcul des effets… ' + Math.round((y + n) / H * 100) + ' %');
      }
    } finally { if (set) freeSet(set); dirty = true; invalidate(); }
    await D({ q: 'effets', doc: doc.id, suite }); if (PS.doc !== doc) return true;
    PS.mode = 'px'; PS.lut = PS.cle; dire('Appliqué sur la photo'); jour('effets ' + W + '×' + H + ' en ' + Math.round(performance.now() - t0) + ' ms'); return true;
  }

  const fin = () => { PS.appui = false; };
  window.addEventListener('pointerdown', () => { PS.appui = true; PS.suite++; }, true); for (const n of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(n, fin, true);
  async function tic() {
    if (!PS.doc || !cur) return; const k = JSON.stringify(state), t = performance.now();
    if (k !== PS.vu) { if (t - PS.chg > 700 && !PS.appui) PS.suite++; Object.assign(PS, { vu: k, chg: t, sc: PS.suite, aFaire: true }); clearTimeout(PS.range); PS.range = setTimeout(() => { PS.range = 0; range(); }, 600); }
    if (PS.occ || t < PS.attend || dirty || raf) return; // dirty : l'aperçu mesure d'abord le verrou d'exposition
    const f = PS.aFaire ? 'aFaire' : PS.aRendre && t - PS.chg > 500 && !PS.appui ? 'aRendre' : ''; if (!f) return;
    PS.occ = true; PS[f] = false; const doc = PS.doc;
    try { if (f === 'aFaire') await appliquer(); else if (!await rendre() && PS.doc === doc) PS.aRendre = true; }
    catch (e) { if (PS.doc === doc) { dire(e.message || String(e)); if (e.occupe) { PS[f] = true; PS.attend = performance.now() + 1000; } else jour(f + ' : ' + (e.message || e)); } }
    finally { PS.occ = false; }
  }
  setInterval(tic, 60); const image = frame; frame = () => { image(); tic(); }; // juste après chaque aperçu : pendant qu'un curseur glisse, le suivant est déjà demandé
  /* « Avant » cache aussi le look dans Photoshop, le temps de l'appui */
  const avant = setBefore; setBefore = b => { if (view.before !== b && PS.doc && PS.mode !== 'off') D({ q: 'montrer', doc: PS.doc.id, on: !b }).catch(() => {}); avant(b); };
  S8PS.essai = { PS, table, etat: () => ({ mode: PS.mode, natif: PS.natif, occ: PS.occ, aRendre: PS.aRendre, aFaire: PS.aFaire, dit: dit.textContent }) };

  (async () => { for (let i = 0; window.__s8pend !== null && i < 200; i++) await new Promise(r => setTimeout(r, 25)); devant(S8PS.premier); })();
})();

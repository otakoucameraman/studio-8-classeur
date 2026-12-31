/* Posé avant tout le reste de la page. Dans Photoshop, la page n'a ni mémoire à elle ni fichiers : tout passe par main.js, en texte.
   Les scripts de Looks (type « text/s8 ») ne démarrent qu'une fois les presets relus. */
(() => {
  const attente = new Map(); let n = 0;
  const P = window.S8PS = { evenement: () => {}, demander: (q, data) => new Promise((ok, ko) => { const id = ++n; attente.set(id, [ok, ko]); window.uxpHost.postMessage(JSON.stringify({ ...q, id }) + '\n' + (data || '')); }) };
  window.addEventListener('message', e => {
    if (typeof e.data !== 'string') return; const i = e.data.indexOf('\n'); let r; try { r = JSON.parse(i < 0 ? e.data : e.data.slice(0, i)); } catch (x) { return; }
    if (!r) return; if (r.ev) { P.evenement(r); return; }
    const a = attente.get(r.id); if (!a) return; attente.delete(r.id);
    if (r.err != null) a[1](Object.assign(new Error(r.err), { occupe: !!r.occupe })); else { r.data = i < 0 ? '' : e.data.slice(i + 1); a[0](r); }
  });
  let garde = {}, t = 0;
  const plusTard = () => { clearTimeout(t); t = setTimeout(() => P.demander({ q: 'garde' }, JSON.stringify(garde)).catch(() => {}), 300); };
  Object.defineProperty(window, 'localStorage', { configurable: true, value: {
    getItem: k => Object.prototype.hasOwnProperty.call(garde, k) ? garde[k] : null, setItem: (k, v) => { garde[k] = String(v); plusTard(); }, removeItem: k => { delete garde[k]; plusTard(); } } });
  const lancer = async () => {
    for (let i = 0; !window.uxpHost && i < 200; i++) await new Promise(r => setTimeout(r, 50));
    const r = await P.demander({ q: 'depart' }); P.premier = r.doc;
    try { const j = JSON.parse(r.data || '{}'); if (j && typeof j === 'object' && !Array.isArray(j)) garde = j; } catch (e) {}
    for (const s of document.querySelectorAll('script[type="text/s8"]')) { const x = document.createElement('script'); x.textContent = s.textContent; s.replaceWith(x); }
  };
  document.addEventListener('DOMContentLoaded', () => lancer().catch(e => { document.body.textContent = 'Looks ne démarre pas : ' + (e.message || e); }));
})();

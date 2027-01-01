// Pose les fenêtres pour l'iPad (voir ipad.css). Les boutons sont ceux de la page, seulement déplacés ; un téléphone garde la mise en page d'origine.
(() => {
  if (Math.min(screen.width, screen.height) < 700) return;
  const b = document.body, q = s => document.querySelector(s);
  const ic = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const el = (t, id, h = '') => { const e = document.createElement(t); e.id = id; e.innerHTML = h; return e; };
  const lire = k => { try { return localStorage.getItem('s8v.ip' + k); } catch { return null; } };
  const noter = (k, v) => { try { localStorage.setItem('s8v.ip' + k, v); } catch { /* navigation privée */ } };
  const redim = () => requestAnimationFrame(() => dispatchEvent(new Event('resize')));
  document.documentElement.classList.add('ip');

  const bM = el('button', 'ipM', ic('<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M9 4.5v15"/>') + 'Médias');
  const bI = el('button', 'ipI', ic('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>') + 'Réglages');
  bM.className = bI.className = 'ipv'; bM.title = 'Montre ou cache les médias'; bI.title = 'Montre ou cache les réglages';
  q('#bar').prepend(bM); q('#bar').append(bI);

  const t = el('div', 'ipT', '<div></div><div></div><div></div>'), [g, c, d] = t.children;
  g.append(q('#bBefore'), q('#bSplit'), q('#bZoom')); c.append(q('#mPlay'), q('#mTime'), q('#mMute')); d.append(q('#mZo'), q('#mZf'), q('#mZi'), q('#bBig'));
  q('#vrow').after(t);

  const pg = el('nav', 'pg'); pg.append(q('#modeSw')); q('#main').after(pg);
  q('#mdMt').innerHTML = ic('<rect x="3" y="5" width="11" height="5.5" rx="1.2"/><rect x="8" y="13.5" width="13" height="5.5" rx="1.2"/>') + 'Montage';
  q('#mdPhoto').innerHTML = ic('<circle cx="12" cy="8.7" r="5"/><circle cx="8.3" cy="14.8" r="5"/><circle cx="15.7" cy="14.8" r="5"/>') + 'Retouche';
  q('#modeSw').prepend(q('#mdMt'));

  // Une seule colonne à la fois sur un petit iPad couché, comme DaVinci : l'image garde sa place.
  const serre = () => innerWidth >= 1024 && innerWidth < 1180;
  const voir = (k, on) => {
    b.classList.toggle('sans' + k, !on); noter(k, on ? 1 : 0);
    if (on && serre()) { const a = k === 'M' ? 'I' : 'M'; b.classList.add('sans' + a); noter(a, 0); }
    bM.classList.toggle('on', !b.classList.contains('sansM')); bI.classList.toggle('on', !b.classList.contains('sansI')); redim();
  };
  voir('M', lire('M') !== '0'); voir('I', lire('I') !== '0');
  bM.onclick = () => voir('M', b.classList.contains('sansM')); bI.onclick = () => voir('I', b.classList.contains('sansI'));
  // Ce qui se règle dans la colonne de droite l'ouvre.
  document.addEventListener('click', e => { if (b.classList.contains('sansI') && e.target.closest('#mTrAdd,#mTtAdd,#mFxAdd,#mSon,#mSpd,#mFmt,#mTrack .jn,#mTt>*,#mFx>*')) voir('I', true); }, true);
  addEventListener('resize', () => { if (serre() && !b.classList.contains('sansM') && !b.classList.contains('sansI')) voir('I', true); });

  // La poignée au-dessus du montage change la hauteur des plans.
  const h = el('div', 'ipG'); h.title = 'Glissez pour agrandir ou réduire le montage'; q('#mt').prepend(h);
  const haut = v => b.style.setProperty('--tk', v + 'px'); if (+lire('H')) haut(+lire('H'));
  let y0 = null, h0 = 0, v = 0;
  h.onpointerdown = e => { h.setPointerCapture(e.pointerId); y0 = e.clientY; v = h0 = q('#mTrack').offsetHeight; };
  h.onpointermove = e => { if (y0 === null) return; v = Math.round(Math.max(44, Math.min(innerHeight * .25, h0 + y0 - e.clientY))); haut(v); redim(); };
  h.onpointerup = h.onpointercancel = () => { if (y0 === null) return; y0 = null; noter('H', v); redim(); };
})();

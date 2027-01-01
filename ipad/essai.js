// Essai dans le simulateur : trois images dessinées, une transition, un export. Rend un compte rendu en une ligne.
const r = { sur: isSecureContext, video: typeof VideoEncoder, son: typeof AudioEncoder, partage: typeof navigator.share, ecran: innerWidth + 'x' + innerHeight, transitions: Object.keys(TRX).length };
const attendre = async (f, s) => { for (let i = 0; i < s * 10; i++) { if (f()) return; await new Promise(z => setTimeout(z, 100)); } throw new Error('trop long : ' + f); };
try {
  r.stockage = await new Promise(z => { const q = indexedDB.open('essai'); q.onsuccess = () => z('oui'); q.onerror = () => z('non'); });
  const dt = new DataTransfer();
  for (const [i, c] of ['#c8553d', '#2a6f97', '#5b4b8a'].entries()) {
    const k = document.createElement('canvas'); k.width = 1280; k.height = 720; const x = k.getContext('2d');
    x.fillStyle = c; x.fillRect(0, 0, 1280, 720); x.fillStyle = '#ffe9b0'; x.beginPath(); x.arc(300 + i * 300, 260, 110, 0, 7); x.fill();
    dt.items.add(new File([await new Promise(z => k.toBlob(z, 'image/jpeg'))], `essai${i}.jpg`, { type: 'image/jpeg' }));
  }
  mtSet(true); const e = document.querySelector('#fOpen'); e.files = dt.files; e.dispatchEvent(new Event('change', { bubbles: true }));
  await attendre(() => cat.length >= 3, 30); for (let i = 0; i < 3; i++) await mtAdd(i); await mtIdle();
  MT.segs.forEach((s, i) => { s.a = 0; s.b = 1; s.t0 = i; }); MT.segs[1].tr = { fx: 'portail', d: .8 }; mtSort(); changed(); mtRender();
  let o = null; await exportVideoHQ({ where: '', put: async b => { o = b; return 'x'; }, done: async () => {} });
  r.export = o ? o.type + ' ' + o.size : document.querySelector('#mMsg').textContent;
  for (const s of MT.segs) s.b = 5; MT.segs.forEach((s, i) => { s.t0 = i * 5; }); changed(); mtRender(); mtSeek(5.45, false);
} catch (x) { r.erreur = String(x && x.stack || x).slice(0, 500); }
return JSON.stringify(r);

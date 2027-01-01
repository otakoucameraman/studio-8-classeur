// Essai dans le simulateur : trois images dessinées, une transition, un export. Rend un compte rendu en une ligne.
const r = { sur: isSecureContext, video: typeof VideoEncoder, son: typeof AudioEncoder, partage: typeof navigator.share, ecran: innerWidth + 'x' + innerHeight, transitions: Object.keys(TRX).length };
const note = t => webkit.messageHandlers.essai.postMessage(Math.round(performance.now() / 1000) + ' s : ' + t);
const attendre = async (f, s) => { for (let i = 0; i < s * 10; i++) { if (f()) return; await new Promise(z => setTimeout(z, 100)); } throw new Error('trop long : ' + f); };
try {
  note(JSON.stringify(r));
  r.stockage = await new Promise(z => { const q = indexedDB.open('essai'); q.onsuccess = () => z('oui'); q.onerror = () => z('non'); });
  const dt = new DataTransfer();
  for (const [i, c] of ['#c8553d', '#2a6f97', '#5b4b8a'].entries()) {
    const k = document.createElement('canvas'); k.width = 1280; k.height = 720; const x = k.getContext('2d');
    x.fillStyle = c; x.fillRect(0, 0, 1280, 720); x.fillStyle = '#ffe9b0'; x.beginPath(); x.arc(300 + i * 300, 260, 110, 0, 7); x.fill();
    dt.items.add(new File([await new Promise(z => k.toBlob(z, 'image/jpeg'))], `essai${i}.jpg`, { type: 'image/jpeg' }));
  }
  note('images dessinées, stockage ' + r.stockage);
  mtSet(true); const e = document.querySelector('#fOpen'); e.files = dt.files; e.dispatchEvent(new Event('change', { bubbles: true }));
  await attendre(() => cat.length >= 3, 60); note('images importées'); for (let i = 0; i < 3; i++) await mtAdd(i); note('posées sur le montage'); await mtIdle(); note('aperçus prêts');
  MT.segs.forEach((s, i) => { s.a = 0; s.b = 1; s.t0 = i; }); MT.segs[1].tr = { fx: 'portail', d: .8 }; mtSort(); changed(); mtRender();
  await new Promise(z => setTimeout(z, 1500)); mtSeek(1.4, false); note('transition posée');
  note('encodeur retenu : ' + JSON.stringify(await hqPlan(1920, 1080, 30)));
  note('export');
  let o = null; const ex = exportVideoHQ({ where: '', put: async b => { o = b; return 'x'; }, done: async () => {} });
  const suivi = setInterval(() => note(document.querySelector('#mMsg').textContent), 4000);
  await Promise.race([ex, new Promise(z => setTimeout(z, 200000))]); clearInterval(suivi);
  // Sur iPad, la vidéo finie attend le bouton : on le touche, et la feuille de partage (qui demande un doigt) est remplacée.
  if (!o && !document.querySelector('#mSave').hidden) {
    Object.defineProperty(navigator, 'share', { configurable: true, value: async d => { o = d.files[0]; } });
    document.querySelector('#mSave').click(); await attendre(() => o, 10);
  }
  r.export = o ? o.type + ' ' + o.size : 'ÉCHEC ' + document.querySelector('#toast').textContent; note('export : ' + r.export);
  if (o) {
    const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.src = URL.createObjectURL(o);
    await new Promise((z, k) => { v.onloadeddata = z; v.onerror = () => k(new Error('vidéo illisible')); setTimeout(() => k(new Error('vidéo muette au chargement')), 20000); });
    r.relue = v.videoWidth + 'x' + v.videoHeight + ' ' + v.duration.toFixed(2) + ' s';
    if (Math.abs(v.duration - 3) > .2) r.relue = 'ÉCHEC durée ' + r.relue;
    note('relue : ' + r.relue);
  }
  for (const s of MT.segs) s.b = 5; MT.segs.forEach((s, i) => { s.t0 = i * 5; }); changed(); mtRender(); mtSeek(5.45, false);
} catch (x) { r.erreur = String(x && x.stack || x).slice(0, 500); }
return JSON.stringify(r);

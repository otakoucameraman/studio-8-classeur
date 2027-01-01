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
  // L'encodeur seul, sans rien de l'application : s'il se bloque ici aussi, c'est le simulateur.
  const seul = async (codec, acc) => {
    let n = 0, e = null; const v = new VideoEncoder({ output: () => n++, error: x => { e = x; } }), k = document.createElement('canvas'); k.width = 1280; k.height = 720; k.getContext('2d').fillRect(0, 0, 9, 9);
    const c = { codec, width: 1280, height: 720, bitrate: 8e6, framerate: 30, hardwareAcceleration: acc };
    try {
      if (!(await VideoEncoder.isConfigSupported(c)).supported) return 'refusé';
      v.configure(c); for (let i = 0; i < 20; i++) { const f = new VideoFrame(k, { timestamp: i * 33333 }); v.encode(f, { keyFrame: !i }); f.close(); }
      return await Promise.race([v.flush().then(() => n + '/20'), new Promise(z => setTimeout(() => z('bloqué à ' + n + '/20, ' + e), 12000))]);
    } catch (x) { return String(x); }
  };
  for (const [c, a] of [['avc1.640028', 'no-preference'], ['avc1.640028', 'prefer-software'], ['avc1.42001f', 'prefer-software'], ['vp09.00.31.08', 'no-preference']]) note('encodeur seul ' + c + ' ' + a + ' : ' + await seul(c, a));
  note('export');
  let o = null; const ex = exportVideoHQ({ where: '', put: async b => { o = b; return 'x'; }, done: async () => {} });
  await Promise.race([ex, new Promise(z => setTimeout(z, 90000))]);
  r.export = o ? o.type + ' ' + o.size : document.querySelector('#mMsg').textContent; note('export : ' + r.export);
  for (const s of MT.segs) s.b = 5; MT.segs.forEach((s, i) => { s.t0 = i * 5; }); changed(); mtRender(); mtSeek(5.45, false);
} catch (x) { r.erreur = String(x && x.stack || x).slice(0, 500); }
return JSON.stringify(r);

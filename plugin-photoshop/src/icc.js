/* Une table de couleurs dans la forme que le calque « Consultation de couleurs » de Photoshop garde : un profil ICC « lien » (D2B0, nombres réels).
   v : N³ triplets, le rouge varie le moins vite. */
function lienICC(N, v) {
  const mluc = t => { const u = new Uint8Array(t ? 28 + t.length * 2 : 16), d = new DataView(u.buffer); d.setUint32(0, 0x6d6c7563); d.setUint32(8, t ? 1 : 0); d.setUint32(12, 12); if (!t) return u; d.setUint32(16, 0x656e5553); d.setUint32(20, t.length * 2); d.setUint32(24, 28); for (let i = 0; i < t.length; i++) d.setUint16(28 + i * 2, t.charCodeAt(i)); return u; };
  const pseq = (() => { const vide = mluc(''), un = new Uint8Array(20 + 2 * vide.length); un.set(vide, 20); un.set(vide, 20 + vide.length); const u = new Uint8Array(12 + 2 * un.length), d = new DataView(u.buffer); d.setUint32(0, 0x70736571); d.setUint32(8, 2); u.set(un, 12); u.set(un, 12 + un.length); return u; })();
  const clut = 28 + v.length * 4, table = new Uint8Array(24 + clut), T = new DataView(table.buffer);
  T.setUint32(0, 0x6d706574); T.setUint16(8, 3); T.setUint16(10, 3); T.setUint32(12, 1); T.setUint32(16, 24); T.setUint32(20, clut);
  T.setUint32(24, 0x636c7574); T.setUint16(32, 3); T.setUint16(34, 3); table[36] = table[37] = table[38] = N;
  for (let i = 0; i < v.length; i++) T.setFloat32(52 + i * 4, v[i]);
  const tags = [['desc', mluc('Sixtine Studio 8')], ['cprt', mluc('Sixtine Studio 8')], ['pseq', pseq], ['D2B0', table]];
  let o = 132 + 12 * tags.length; const pos = tags.map(([, t]) => { const p = o; o += (t.length + 3) & ~3; return p; });
  const u = new Uint8Array(o), d = new DataView(u.buffer), mot = (p, s) => { for (let i = 0; i < 4; i++) u[p + i] = s.charCodeAt(i); };
  d.setUint32(0, o); mot(4, 'ADBE'); d.setUint32(8, 0x04000000); mot(12, 'link'); mot(16, 'RGB '); mot(20, 'RGB '); [2026, 1, 1].forEach((x, i) => d.setUint16(24 + i * 2, x)); mot(36, 'acsp');
  d.setUint32(68, 0xf6d6); d.setUint32(72, 0x10000); d.setUint32(76, 0xd32d); mot(80, 'ADBE');
  d.setUint32(128, tags.length); tags.forEach(([n, t], i) => { mot(132 + i * 12, n); d.setUint32(136 + i * 12, pos[i]); d.setUint32(140 + i * 12, t.length); u.set(t, pos[i]); });
  const h = [0x811c9dc5, 0x1000193, 0x9e3779b9, 0x85ebca77]; // identifiant propre à chaque table (pas un vrai MD5) : Photoshop ne peut pas la confondre avec la précédente
  for (let i = 0; i < table.length; i += 4) { const x = T.getUint32(i); for (let k = 0; k < 4; k++) h[k] = Math.imul(h[k] ^ x, 0x1000193 + k * 2) ^ h[k] >>> 15; }
  h.forEach((x, k) => d.setUint32(84 + k * 4, x >>> 0));
  return u;
}
if (typeof module !== 'undefined') module.exports = { lienICC };

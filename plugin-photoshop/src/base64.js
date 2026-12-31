/* Base 64, commun à la page et à Photoshop : les deux ne se parlent qu'en texte */
const S64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const PAIRES = (() => { const h = new Uint8Array(8192); for (let i = 0; i < 4096; i++) { h[i * 2] = S64.charCodeAt(i >> 6); h[i * 2 + 1] = S64.charCodeAt(i & 63); } return new Uint16Array(h.buffer); })(); // deux lettres d'un coup
const CODE = (() => { const t = new Uint8Array(256); for (let i = 0; i < 64; i++) t[S64.charCodeAt(i)] = i; return t; })();
function vers64(u) {
  const out = [], n = u.length - u.length % 3, t = new Uint8Array(32768), w = new Uint16Array(t.buffer);
  for (let i = 0; i < n;) { const e = Math.min(n, i + 24576); let o = 0; for (; i < e; i += 3) { const v = u[i] << 16 | u[i + 1] << 8 | u[i + 2]; w[o++] = PAIRES[v >> 12]; w[o++] = PAIRES[v & 4095]; } out.push(String.fromCharCode.apply(null, t.subarray(0, o * 2))); }
  if (u.length - n === 1) { const v = u[n] << 4; out.push(S64[v >> 6] + S64[v & 63] + '=='); } else if (u.length - n === 2) { const v = u[n] << 10 | u[n + 1] << 2; out.push(S64[v >> 12] + S64[v >> 6 & 63] + S64[v & 63] + '='); }
  return out.join('');
}
function de64(s) {
  let l = s.length; while (l && s[l - 1] === '=') l--;
  const u = new Uint8Array(l * 3 >> 2); let o = 0, i = 0;
  for (; i + 3 < l; i += 4) { const v = CODE[s.charCodeAt(i)] << 18 | CODE[s.charCodeAt(i + 1)] << 12 | CODE[s.charCodeAt(i + 2)] << 6 | CODE[s.charCodeAt(i + 3)]; u[o++] = v >> 16; u[o++] = v >> 8 & 255; u[o++] = v & 255; }
  if (l - i === 2) u[o++] = CODE[s.charCodeAt(i)] << 2 | CODE[s.charCodeAt(i + 1)] >> 4;
  else if (l - i === 3) { const v = CODE[s.charCodeAt(i)] << 10 | CODE[s.charCodeAt(i + 1)] << 4 | CODE[s.charCodeAt(i + 2)] >> 2; u[o++] = v >> 8; u[o++] = v & 255; }
  return u;
}

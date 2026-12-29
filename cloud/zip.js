// Archive ZIP fabriquée au fil de l'eau, sans compression (un JPEG ne se comprime plus). L'application
// donne la taille et la somme de contrôle de chaque photo : le serveur n'a rien à calculer.
// Un gros album part en plusieurs archives : aucune n'approche les 4 Go du format ZIP, ni le nombre de fichiers
// que le serveur peut ouvrir pour une seule demande, et une coupure ne fait pas tout recommencer.
const enc = new TextEncoder();
const LOCAL = 30, CENTRAL = 46, END = 22;

/** Les archives d'un album, dans l'ordre des photos : 2 Go et 300 photos au plus chacune. */
export function zipParts(files, bytes = 2e9, count = 300) {
  const out = [];
  let n = 0;
  for (const f of files) {
    if (!out.length || out[out.length - 1].length >= count || n + f.s > bytes) { out.push([]); n = 0; }
    out[out.length - 1].push(f);
    n += f.s;
  }
  return out;
}

export const zipSize = (files) => files.reduce((n, f) => n + LOCAL + CENTRAL + 2 * enc.encode(f.n).length + f.s, END);

function head(f, ms, at) {
  const name = enc.encode(f.n), local = at === undefined;
  const b = new Uint8Array((local ? LOCAL : CENTRAL) + name.length), v = new DataView(b.buffer), d = new Date(ms);
  let i = 0;
  const w16 = (x) => { v.setUint16(i, x, true); i += 2; }, w32 = (x) => { v.setUint32(i, x, true); i += 4; };
  w32(local ? 0x04034b50 : 0x02014b50);
  if (!local) w16(20);
  w16(20); w16(0x0800); w16(0); // nom en UTF-8, sans compression
  w16((d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1));
  w16(((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate());
  w32(f.c); w32(f.s); w32(f.s); w16(name.length); w16(0);
  if (!local) { w16(0); w16(0); w16(0); w32(0); w32(at); }
  b.set(name, i);
  return b;
}

/** Écrit l'archive dans `out` ; `open(f)` rend le flux d'une photo. */
export async function zipStream(files, ms, open, out) {
  const put = async (b) => { const w = out.getWriter(); await w.write(b); w.releaseLock(); };
  const at = [];
  let pos = 0;
  for (const f of files) {
    at.push(pos);
    const h = head(f, ms);
    await put(h);
    const body = await open(f);
    if (!body) throw new Error("photo manquante : " + f.n);
    await body.pipeTo(out, { preventClose: true });
    pos += h.length + f.s;
  }
  const start = pos;
  for (const [i, f] of files.entries()) { const h = head(f, ms, at[i]); await put(h); pos += h.length; }
  const e = new DataView(new ArrayBuffer(END));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, pos - start, true); e.setUint32(16, start, true);
  await put(new Uint8Array(e.buffer));
  await out.close();
}

"""Prépare les données des vraies pellicules de Looks (public/studio8/index.html, bloc « argentique »).

Lit les fiches techniques numérisées par spectral_film_lut (Jan Lohse, licence MIT) comme de simples nombres
(aucun code du projet n'est exécuté) et les réduit à ce dont le moteur a besoin.
Usage : python -I pellicules-donnees.py <dossier data de spectral_film_lut> <sortie.json>   (numpy, scipy, colour-science)
"""
import ast, json, pathlib, sys
import numpy as np, colour
from scipy.interpolate import PchipInterpolator
from scipy.optimize import minimize, nnls

WL = np.arange(400, 721, 10.0)
NEG = dict(portra160='kodak_portra_160', portra400='kodak_portra_400', portra800='kodak_portra_800', gold200='kodak_gold_200',
  ultramax='kodak_ultramax_400', ektar='kodak_ektar_100', pro400h='fuji_pro_400h', pro160s='fuji_pro_160s', superia='fuji_superia_xtra_400',
  reala='fuji_superia_reala', c200='fuji_c200', natura='fuji_natura_1600', vista='agfa_vista_100', v50d='kodak_5203', v250d='kodak_5207',
  v200t='kodak_5213', v500t='kodak_5219', eterna500='fuji_eterna_500')
POS = dict(provia='fuji_provia_100f', velvia='fuji_velvia_50', kodachrome='kodachrome_64', ektachrome='kodak_ektachrome_100d', fp100c='fuji_fp100c')
BW = dict(trix='kodak_trix_400', xx5222='kodak_5222')
PAP = dict(endura='kodak_portra_endura', premier='kodak_endura_premier', crystal='fuji_ca_dpII', k2383='kodak_2383', k2393='kodak_2393', f3523='fuji_3523XD', polymax='kodak_polymax_fine_art')

root = pathlib.Path(sys.argv[1])

def lit(node, names):
    """Valeur d'une expression faite uniquement de nombres, textes, listes, dictionnaires et noms déjà lus."""
    if isinstance(node, ast.Name): return names[node.id]
    if isinstance(node, ast.Subscript): return lit(node.value, names)[lit(node.slice, names)]
    if isinstance(node, (ast.List, ast.Tuple)): return [lit(n, names) for n in node.elts]
    if isinstance(node, ast.Dict): return {lit(k, names): lit(v, names) for k, v in zip(node.keys, node.values)}
    if isinstance(node, ast.BinOp): # « x - 1.1 » dans quelques fiches
        a, b = lit(node.left, names), lit(node.right, names)
        return {ast.Add: a + b, ast.Sub: a - b, ast.Mult: a * b, ast.Div: b and a / b}[type(node.op)]
    if isinstance(node, ast.DictComp):
        g = node.generators[0]; return {lit(node.key, dict(names, x=x, y=y)): lit(node.value, dict(names, x=x, y=y)) for x, y in lit(g.iter.func.value, names).items()}
    return ast.literal_eval(node)

def fiche(stem):
    path = next(root.glob(f'*/{stem}.py'))
    names, out = {}, []
    for n in ast.parse(path.read_text('utf-8')).body:
        if not isinstance(n, ast.Assign): continue
        v = n.value
        if isinstance(v, ast.Call) and getattr(v.func, 'id', '') == 'FilmData':
            out.append({k.arg: lit(k.value, names) for k in v.keywords})
        elif not isinstance(v, ast.Call):
            try: names[n.targets[0].id] = lit(v, names)
            except (KeyError, ValueError, TypeError): pass
    return out[0]

def table(path, name):
    for n in ast.parse(path.read_text('utf-8')).body:
        if isinstance(n, ast.Assign) and n.targets[0].id == name and isinstance(n.value, (ast.List, ast.Dict)): return lit(n.value, {})

def sp(d, wl=WL, slope=True):
    """Courbe spectrale au pas de 10 nm ; hors des mesures, la pente du bord se prolonge vers le bas (jamais vers le haut)."""
    x = np.array(sorted(d)); y = np.array([d[k] for k in x], float)
    r = PchipInterpolator(x, y, extrapolate=False)(np.clip(wl, x[0], x[-1]))
    if slope:
        k = min(6, len(x) - 1)
        a = max((y[k] - y[0]) / (x[k] - x[0]), 0); b = min((y[-1] - y[-1 - k]) / (x[-1] - x[-1 - k]), 0)
        r = np.where(wl < x[0], y[0] + a * (wl - x[0]), np.where(wl > x[-1], y[-1] + b * (wl - x[-1]), r))
    return r

cm = colour.MSDS_CMFS['CIE 1931 2 Degree Standard Observer']; cmf = np.array([cm[w] for w in WL])
def illum(k): s = colour.sd_CIE_illuminant_D_series(colour.temperature.CCT_to_xy_CIE_D(k * 1.4388 / 1.438)) if k >= 4000 else colour.sd_blackbody(k); return np.array([s[w] if k >= 4000 else colour.sd_blackbody(k)[w] for w in WL])
D65 = illum(6500)
XYZ2RGB = np.array([[3.2404542, -1.5371385, -.4985314], [-.9692660, 1.8760108, .0415560], [.0556434, -.2040259, 1.0572252]])
OUT = (cmf * D65[:, None]) / (cmf[:, 1] @ D65)          # transmission -> XYZ
OUT = OUT @ XYZ2RGB.T; OUT = OUT / OUT.sum(0)            # transmission -> sRVB linéaire, blanc = 1

# Trois réflectances lisses, positives, de somme 1, qui redonnent exactement le rouge, le vert et le bleu sRVB
n = len(WL); L = np.diff(np.eye(n), 2, axis=0)
def cout(v): m = v.reshape(3, n); return ((m @ L.T) ** 2).sum() * 100 + ((np.diff(m, axis=1)) ** 2).sum()
A = np.vstack([np.kron(np.eye(3), OUT[:, c]) for c in range(3)]); b = np.eye(3).reshape(-1)
S1 = np.tile(np.eye(n), (1, 3))[:-1]
sol = minimize(cout, np.full(3 * n, 1 / 3), method='SLSQP', bounds=[(0, 1)] * (3 * n), options=dict(maxiter=300, ftol=1e-9),
  constraints=[dict(type='eq', fun=lambda v: np.concatenate([(v.reshape(3, n) @ OUT).reshape(-1) - np.eye(3).reshape(-1)])[:9]),
               dict(type='eq', fun=lambda v: v.reshape(3, n).sum(0)[3:-3:1] - 1), dict(type='ineq', fun=lambda v: 1e-3 - (v.reshape(3, n).sum(0) - 1) ** 2)])
BASE = sol.x.reshape(3, n); print('base', sol.success, np.round(BASE @ OUT, 3).tolist())

dens = root.parent / 'core' / 'densiometry.py'
STAT = {'status_a': table(dens, 'STATUS_A'), 'status_m': table(dens, 'STATUS_M')}
def status(kind):
    m = np.stack([10 ** np.maximum(sp(c), -1) * (sp(c) > .05) for c in STAT[kind]], 1); return m / m.sum(0)

def courbes(f, mini=None):
    h = [np.array(sorted(c)) for c in f['sensiometric_curve']]
    base = f.get('exposure_base', 10); y = [np.array([c[k] for k in x], float) for c, x in zip(f['sensiometric_curve'], h)]
    ref = np.log10(12.5 / f['iso']) if f.get('iso') else 0.
    if base != 10: h = [x * np.log10(base) + ref for x in h]
    return h, y, ref

def lisse(h, y, x):
    """Courbe densité / exposition sur l'axe x, prolongée en douceur (pied et épaule) au-delà des mesures."""
    p = PchipInterpolator(h, y); r = p(np.clip(x, h[0], h[-1])); s = p.derivative()
    for bord, sens in ((h[0], -1), (h[-1], 1)):
        e = h[-1] - h[0]; g = (p(h[-1]) - p(h[-1] - .12 * e)) / (.12 * e) if sens > 0 else (p(h[0] + .08 * e) - p(h[0])) / (.08 * e)
        t = np.maximum((x - bord) * sens, 0); portee = 1.1 if sens > 0 else .25
        r = r + sens * g * portee * (1 - np.exp(-t / portee))
    return r

def film(f, papier):
    neg = f['film_type'] == 'negative'
    h, y, ref = courbes(f)
    if f['density_measure'] == 'bw':
        x = ref + np.linspace(-3.2, 3.2, 49) if not papier else np.linspace(h[0][0], h[0][-1], 49)
        d = lisse(h[0], y[0], x); s = 10 ** sp(f['log_sensitivity'][0]) if f.get('log_sensitivity') else np.ones(n)
        m = np.array([(s * illum(5500) * BASE[c]).sum() for c in range(3)]); m /= m.sum()
        return dict(x=[float(x[0] - ref), float(x[-1] - ref)], d=[np.round(d - d.min(), 3).tolist()], m=np.round(m, 4).tolist())
    M = status(f['density_measure'])
    dye = f.get('spectral_density'); dmin = np.maximum(sp(f['d_min_sd']), 0) if f.get('d_min_sd') else np.zeros(n)
    if dye: dye = np.stack([sp(c) for c in dye], 1)
    else: # fiche photo : seule la somme des trois colorants est publiée ; formes d'un négatif Vision3, ajustées à cette somme
        G = np.stack([sp(c) for c in fiche('kodak_5207')['spectral_density']], 1); G = np.maximum(G - G[2:-2].min(), .002)
        som = np.maximum(sp(f['d_ref_sd']) - dmin, .02); a = nnls(G, som)[0]
        dye = G * (som / np.maximum(G @ a, .02)).clip(.5, 2)[:, None]
    if min(dye[2:-2].min(0)) > .05: dye = dye - dye[2:-2].min(1).min() # le support est compté dans chaque couche
    dye = np.maximum(dye, .002); 
    if dye.shape[1] == 3: dye = dye / (M * dye).sum(0)
    X = M.T @ dye; Xi = np.linalg.inv(X)
    x = ref + np.linspace(-3.2, 3.2, 49) if not papier else np.linspace(min(c[0] for c in h) - .3, max(c[-1] for c in h) + .3, 49)
    d = np.stack([lisse(a, b, x) for a, b in zip(h, y)], 1); d0 = d.min(0); d = np.maximum((d - d0) @ Xi.T, 0)
    d = np.maximum.accumulate(d) if neg else np.maximum.accumulate(d[::-1])[::-1] # une courbe de pellicule ne revient jamais en arrière
    S = np.stack([10 ** sp(c) for c in f['log_sensitivity']], 1)
    r = dict(x=[float(x[0] - ref), float(x[-1] - ref)], d=np.round(d.T, 3).tolist(), y=np.round(dye.T, 3).tolist())
    if papier: s = S * illum(3000)[:, None]; r['s'] = np.round(s / s.max(0), 5).tolist()
    else:
        k = f.get('exposure_kelvin', 5500); m = (S * illum(k)[:, None]).T @ BASE.T
        r['m'] = np.round(m / m.sum(1, keepdims=True), 4).tolist()
    r['b'] = np.round(dmin, 3).tolist()
    return r

out = dict(wl=[400, 720, 10], o=np.round(OUT, 5).tolist(), neg={}, pos={}, bw={}, pap={})
for grp, d in (('neg', NEG), ('pos', POS), ('bw', BW), ('pap', PAP)):
    for k, stem in d.items():
        f = fiche(stem)
        try: r = film(f, grp == 'pap')
        except Exception as e: print('échec', k, type(e).__name__, e); continue
        if r is None: print('sans colorants séparés', k, [q for q in f if 'sd' in q or 'dens' in q]); continue
        r['n'] = f['name']; out[grp][k] = r
        if 'm' in r and grp != 'bw': print(k, 'M', np.round(r['m'], 2).tolist(), 'D gris', [round(float(np.interp(0, np.linspace(*r['x'], 49), c)), 2) for c in r['d']], 'max', [max(c) for c in r['d']])
        else: print(k, 'max', [max(c) for c in r['d']], r['x'])
pathlib.Path(sys.argv[2]).write_text(json.dumps(out, separators=(',', ':')).replace('0.', '.'))
print(pathlib.Path(sys.argv[2]).stat().st_size)

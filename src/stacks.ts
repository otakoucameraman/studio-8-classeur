// Piles (rafales) : regroupe les photos prises à quelques secondes d'intervalle,
// comme l'empilement automatique de Bridge ou les piles de Capture One.
// Logique pure, sans DOM : la Bibliothèque fournit les fonctions d'accès.

export interface Stack<T> {
  id: string;      // identifiant stable : chemin du premier membre dans le temps
  top: T;          // image affichée quand la pile est fermée
  members: T[];    // tous les membres, triés par heure de prise de vue
}

export interface StackOpts<T> {
  gapMs: number;                          // écart maximal entre deux vues consécutives (inclus)
  key: (it: T) => number | null;          // heure de prise de vue en ms (null = jamais empilé)
  dirOf: (it: T) => string;               // dossier : on n'empile jamais entre dossiers
  eligible: (it: T) => boolean;           // ex. : photos seulement, pas les dossiers ni les vidéos
  idOf?: (it: T) => string;               // par défaut : it.path
  rating?: (it: T) => number;             // si fourni : la mieux notée passe en tête
  pickTop?: (members: T[]) => T;          // choix de la tête sur mesure (prioritaire)
}

const pathOf = (it: unknown): string => String((it as { path?: string }).path ?? "");

/** Construit les piles. Les groupes d'une seule image ne sont pas des piles. */
export function buildStacks<T>(items: T[], opts: StackOpts<T>): Stack<T>[] {
  const idOf = opts.idOf ?? pathOf;
  // 1. Candidats rangés par dossier, avec leur heure et leur rang d'origine
  const byDir = new Map<string, { it: T; t: number; i: number }[]>();
  items.forEach((it, i) => {
    if (!opts.eligible(it)) return;
    const t = opts.key(it);
    if (t == null || !Number.isFinite(t)) return;
    const d = opts.dirOf(it);
    let arr = byDir.get(d);
    if (!arr) byDir.set(d, (arr = []));
    arr.push({ it, t, i });
  });
  // 2. Dans chaque dossier : tri par heure, puis chaînage (écart avec la vue précédente)
  const groups: { first: number; members: { it: T; t: number; i: number }[] }[] = [];
  for (const arr of byDir.values()) {
    arr.sort((a, b) => a.t - b.t || a.i - b.i);
    let cur: typeof arr = [];
    const close = () => { if (cur.length > 1) groups.push({ first: Math.min(...cur.map((m) => m.i)), members: cur }); };
    for (const m of arr) {
      if (cur.length && m.t - cur[cur.length - 1].t > opts.gapMs) { close(); cur = []; }
      cur.push(m);
    }
    close();
  }
  // 3. Ordre des piles = position de leur premier membre dans la liste d'origine
  groups.sort((a, b) => a.first - b.first);
  return groups.map((g) => {
    const members = g.members.map((m) => m.it);
    return { id: idOf(members[0]), top: chooseTop(members, opts), members };
  });
}

/** Tête de pile : pickTop, sinon la mieux notée (la plus ancienne en cas d'égalité), sinon la première. */
function chooseTop<T>(members: T[], opts: StackOpts<T>): T {
  if (opts.pickTop) { const p = opts.pickTop(members); if (members.includes(p)) return p; }
  if (opts.rating) {
    let best = members[0], br = opts.rating(best);
    for (const m of members) { const r = opts.rating(m); if (r > br) { best = m; br = r; } }
    return best;
  }
  return members[0];
}

/** Index « id d'image → pile » pour savoir vite si une vignette appartient à une pile. */
export function stackIndex<T>(stacks: Stack<T>[], idOf: (it: T) => string = pathOf): Map<string, Stack<T>> {
  const m = new Map<string, Stack<T>>();
  for (const s of stacks) for (const it of s.members) m.set(idOf(it), s);
  return m;
}

/**
 * Liste à afficher : chaque pile apparaît à la place de son premier membre (ordre d'origine).
 * Pile fermée → seulement la tête ; pile ouverte (id dans `expanded`) → tous les membres par heure.
 * Les images hors pile gardent exactement leur place.
 */
export function flattenStacks<T>(items: T[], stacks: Stack<T>[], expanded: ReadonlySet<string>, idOf: (it: T) => string = pathOf): T[] {
  const idx = stackIndex(stacks, idOf);
  const done = new Set<string>();
  const out: T[] = [];
  for (const it of items) {
    const s = idx.get(idOf(it));
    if (!s) { out.push(it); continue; }
    if (done.has(s.id)) continue;
    done.add(s.id);
    if (expanded.has(s.id)) out.push(...s.members); else out.push(s.top);
  }
  return out;
}

/** Comptes utiles pour la barre d'état : piles, images empilées, images masquées (piles fermées). */
export function stackCounts<T>(stacks: Stack<T>[], expanded: ReadonlySet<string> = new Set()): { stacks: number; grouped: number; hidden: number } {
  let grouped = 0, hidden = 0;
  for (const s of stacks) { grouped += s.members.length; if (!expanded.has(s.id)) hidden += s.members.length - 1; }
  return { stacks: stacks.length, grouped, hidden };
}

/** Auto-vérification sans framework : renvoie la liste des échecs (vide = tout va bien). */
export function selfTest(): string[] {
  type P = { path: string; dir: string; t: number | null; r?: number; ok?: boolean };
  const fail: string[] = [];
  const opts = (gap: number, extra: Partial<StackOpts<P>> = {}): StackOpts<P> =>
    ({ gapMs: gap, key: (p) => p.t, dirOf: (p) => p.dir, eligible: (p) => p.ok !== false, ...extra });
  const eq = (name: string, a: unknown, b: unknown) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) fail.push(`${name} : obtenu ${x}, attendu ${y}`); };
  const ids = (l: P[]) => l.map((p) => p.path);

  // Chaînage : 0, 1500, 3000 avec un écart de 2000 → une seule pile (chaîne), même si 0→3000 > 2000
  const a: P[] = [{ path: "a", dir: "/d", t: 0 }, { path: "b", dir: "/d", t: 1500 }, { path: "c", dir: "/d", t: 3000 }, { path: "z", dir: "/d", t: 9000 }];
  const sa = buildStacks(a, opts(2000));
  eq("chaînage", sa.map((s) => ids(s.members)), [["a", "b", "c"]]);
  eq("chaînage id", sa[0]?.id, "a");

  // Limite d'écart : exactement gapMs → groupé ; gapMs + 1 → séparé
  eq("limite incluse", buildStacks([{ path: "a", dir: "/d", t: 0 }, { path: "b", dir: "/d", t: 2000 }], opts(2000)).length, 1);
  eq("limite dépassée", buildStacks([{ path: "a", dir: "/d", t: 0 }, { path: "b", dir: "/d", t: 2001 }], opts(2000)).length, 0);

  // Dossiers différents : jamais dans la même pile
  eq("dossiers", buildStacks([{ path: "a", dir: "/x", t: 0 }, { path: "b", dir: "/y", t: 10 }], opts(2000)).length, 0);

  // Heure inconnue ou non éligible : jamais empilé
  const n: P[] = [{ path: "a", dir: "/d", t: null }, { path: "b", dir: "/d", t: 0 }, { path: "c", dir: "/d", t: 100, ok: false }];
  eq("heures nulles", buildStacks(n, opts(2000)).length, 0);

  // Ordre stable : liste triée par nom alors que l'heure est inversée ; les autres restent en place
  const o: P[] = [
    { path: "x", dir: "/d", t: null }, { path: "b2", dir: "/d", t: 1000 }, { path: "y", dir: "/d", t: 50000 },
    { path: "b1", dir: "/d", t: 0 }, { path: "w", dir: "/d", t: null },
  ];
  const so = buildStacks(o, opts(2000));
  eq("ordre membres (par heure)", so.map((s) => ids(s.members)), [["b1", "b2"]]);
  eq("id stable (premier par heure)", so[0]?.id, "b1");
  eq("aplatir fermé", ids(flattenStacks(o, so, new Set())), ["x", "b1", "y", "w"]);
  eq("aplatir ouvert", ids(flattenStacks(o, so, new Set(["b1"]))), ["x", "b1", "b2", "y", "w"]);
  eq("comptes", stackCounts(so), { stacks: 1, grouped: 2, hidden: 1 });

  // Tête : la mieux notée ; pickTop prioritaire
  const r: P[] = [{ path: "a", dir: "/d", t: 0, r: 1 }, { path: "b", dir: "/d", t: 500, r: 4 }, { path: "c", dir: "/d", t: 900, r: 4 }];
  eq("tête notée", buildStacks(r, opts(2000, { rating: (p) => p.r ?? 0 }))[0]?.top.path, "b");
  eq("tête par défaut", buildStacks(r, opts(2000))[0]?.top.path, "a");
  eq("pickTop", buildStacks(r, opts(2000, { pickTop: (m) => m[m.length - 1] }))[0]?.top.path, "c");
  return fail;
}

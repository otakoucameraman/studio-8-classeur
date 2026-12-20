// `append` et `replaceChildren` ignorent null / false / undefined : on peut écrire
// `cond ? h(...) : null` directement dans la liste des enfants.
type Kid = Node | string | null | false | undefined;
declare global {
  interface ParentNode {
    append(...nodes: Kid[]): void;
    replaceChildren(...nodes: Kid[]): void;
  }
}
for (const proto of [Element.prototype, DocumentFragment.prototype, Document.prototype] as unknown as Record<string, (...n: Kid[]) => void>[]) {
  for (const name of ["append", "replaceChildren"]) {
    const orig = proto[name];
    proto[name] = function (this: unknown, ...nodes: Kid[]) {
      return orig.apply(this, nodes.filter((n) => n !== null && n !== false && n !== undefined));
    };
  }
}
export {};

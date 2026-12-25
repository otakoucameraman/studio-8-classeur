// Vérifie, sans carte graphique, que les 18 looks et les looks à plusieurs nœuds passent dans l'inspecteur sans rien perdre. node etats.mjs moteur.js
import fs from 'node:fs';import vm from 'node:vm';import assert from 'node:assert';
const c=vm.createContext({console,N:{argLut(){}}});vm.runInContext(fs.readFileSync(process.argv[2],'utf8'),c);
const n=vm.runInContext(`(()=>{const P=PARAMS,nv=P[P.length-1].o+1,V=()=>{const v=new Float64Array(nv);for(const p of P)if(p.t==='color')[0,1,2].forEach(i=>v[p.o+i]=parseInt(p.def.substr(1+2*i,2),16)/255);else v[p.o]=p.def;return v;},J=JSON.stringify,ko=[];
  const net=s=>{s=clone(s);delete s.chain;s.vid=0;return J(s,(k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).filter(k=>!['fam_','name','g_'].includes(k)).sort().map(k=>[k,x[k]])):typeof x==='number'?+x.toFixed(6):x);};
  LOOKS.forEach((l,i)=>{const v=V();S8.look(LOOKN.indexOf(l.n),v);const a=net(sanitize(merge(DEF,l.s))),b=net(S8.etat(v,'').st);if(a!==b)ko.push(l.n+'\\n'+a+'\\n'+b);});
  const A=clone(NEUTRAL),B=clone(DEF);A.base={...A.base,on:true,ev:.5};B.film.stock='arg_velvia';const s=clone(B);s.chain={i:1,nodes:[{n:'a',on:true,st:A},{n:'b',on:true,st:null}]};const v=V(),r=S8.lire(J({app:'studio-8-vision',state:s}),v);
  v[P.find(p=>p.nom==='film_mix').o]=.3;const L=nodeStates(S8.etat(v,r.b).st);if(L.length!==2||L[0].base.ev!==.5||L[1].film.mix!==.3||L[1].film.stock!=='arg_velvia')ko.push('noeuds '+J(L).slice(0,600));
  let e='';try{S8.lire('bonjour',V());}catch(x){e=x.message;}if(!/look/.test(e))ko.push('texte quelconque accepté');
  const t=S8.ecrire(v,r.b),w=V();S8.lire(t,w);if(J([...w])!==J([...v]))ko.push('copier-coller');
  return ko;})()`,c);
assert.equal(n.length,0,n.join('\n').slice(0,3000));console.log('looks, nœuds, copier-coller : tout passe');

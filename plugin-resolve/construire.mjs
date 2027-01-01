// Prépare le plugin DaVinci Resolve à partir de Looks (public/studio8/index.html) :
//  - moteur.js  : le moteur de Looks tel quel (données, shaders, calculs), suivi de src/pont.js ;
//  - reglages.h : la liste des réglages de l'inspecteur, tirée de celle de Looks (mêmes noms, mêmes bornes).
// Usage : node plugin-resolve/construire.mjs <dossier de sortie>
import fs from 'node:fs';import path from 'node:path';import vm from 'node:vm';import {fileURLToPath} from 'node:url';
const ici=path.dirname(fileURLToPath(import.meta.url)),sortie=process.argv[2];if(!sortie)throw new Error('dossier de sortie manquant');
const html=fs.readFileSync(path.join(ici,'../public/studio8/index.html'),'utf8');
const entre=(a,b)=>{const i=html.indexOf(a),j=html.indexOf(b,i);if(i<0||j<0||html.indexOf(a,i+1)>=0)throw new Error('repère introuvable ou en double : '+a);return html.slice(i,j);};
const moteur=entre('\nconst STOCKS=[','/* ---------- Décodeur TIFF');
const menus=entre('\nconst pct=v=>','\nconst syncers=[];');
const masques=entre('\nconst MK_K=','\nconst MK_NEW=')+entre('\nfunction mkClean(m){','\nconst mkId='); // lecture d'un look à masques
const base=moteur+masques+'\nlet state=clone(DEF);\n'+menus;
const ctx=vm.createContext({console});
const L=vm.runInContext(base+';({MODS,DEF,STOCKS,STOCK_CATS,LENSES,LOOKS,VCAMS,DIFF_STR})',ctx);

/* Un menu de Resolve retient un numéro, pas un nom : l'ordre est gardé dans ordre.json, et tout nouveau choix va à la fin */
const fOrdre=path.join(ici,'ordre.json'),ordre=fs.existsSync(fOrdre)?JSON.parse(fs.readFileSync(fOrdre,'utf8')):{};
const ranger=(cle,opts)=>{const m=new Map(opts.map(o=>[String(o[0]),o])),a=(ordre[cle]||[]);
  for(const k of a)if(!m.has(k))throw new Error(`« ${k} » a disparu de ${cle} : les projets enregistrés changeraient de réglage`);
  for(const k of m.keys())if(!a.includes(k))a.push(k);ordre[cle]=a;return a.map(k=>m.get(k));};
const CAT={arg:'Argentique',neg:'Négatif',cine:'Cinéma',slide:'Diapo',fuji:'Fujifilm',bw:'Noir et blanc'};
const FAM={R:'Rouge',O:'Orange / peau',Y:'Jaune',G:'Vert',C:'Cyan',B:'Bleu / ciel',M:'Magenta'};
const PLAN=['vid','film','grain','hal','glow','diff','base','col','fin','lens','prism','net','flick','dmg','zone'];
const TITRE={vid:'Source et sortie',film:'Pellicule',hal:'Halation',glow:'Glow',base:'Réglages de base',col:'Couleur',zone:'Zone protégée',dmg:'Usure du film',flick:'Flicker',net:'Netteté et clarté'};
const P=[];
for(const id of PLAN){const M=L.MODS.find(m=>m.id===id),d=L.DEF[id],grp=TITRE[id]||M.t;
  if(id!=='vid')P.push({nom:id+'_on',grp,l:'Activer',aide:'Met en marche ce groupe de réglages.',t:'check',def:d.on?1:0,m:id,k:'on'});
  if(id==='zone')for(const [k,l] of [['x','Position : gauche ↔ droite'],['y','Position : haut ↔ bas']])P.push({nom:'zone_'+k,grp,l,aide:'',t:'num',def:d[k],min:0,max:1,pas:.01,m:id,k});
  let sous='';for(const c of M.c){if(c.type==='head'&&c.l)sous=' · '+c.l.replace(/ *[(:].*/,''); // les titres de l'outil deviennent des sous-dossiers
    if(!c.k||!(c.k in d)||(id==='col'&&c.k==='fam'))continue;
    let l=c.l||({stock:'Pellicule',preset:'Objectif'})[c.k]||c.k;if(id==='col'&&/^[hsl][ROYGCBM]$/.test(c.k))l=FAM[c.k[1]]+' : '+l.toLowerCase();if(c.k==='g')l='Dosage du groupe';
    const p={nom:id+'_'+c.k,grp:c.k==='g'?grp:grp+sous,l:l.replace(/ *\([^)]*\)/g,'').replace(/^Tirage : /,'Tirage '),aide:l,m:id,k:c.k,def:d[c.k]};
    if(c.type==='check')p.t='check',p.def=p.def?1:0;
    else if(c.type==='color')p.t='color';
    else if(c.type==='sel'||c.type==='chips'||c.type==='stock'||c.type==='lens'){p.t='menu';
      let o=c.type==='stock'?[...L.STOCK_CATS.flatMap(([k])=>L.STOCKS.filter(s=>s.c===k)).map(s=>[s.id,CAT[s.c]+' · '+s.n.replace(/^Style /,'')])]
        :c.type==='lens'?[...L.LENSES.map(s=>[s.id,s.b==='Génériques'?s.n:s.b+' · '+s.n]),['perso','Personnalisé']]:typeof c.opts==='function'?c.opts():c.opts;
      o=ranger(p.nom,o);p.ids=o.map(x=>x[0]);p.opts=o.map(x=>x[1]);p.def=p.ids.indexOf(id==='vid'&&c.k==='cam'?'g24':p.def);if(p.def<0)throw new Error('valeur de départ absente : '+p.nom);}
    else if(typeof c.min==='number')p.t='num',p.min=c.min,p.max=c.max,p.pas=c.step;
    else throw new Error('réglage inconnu : '+p.nom);
    P.push(p);}
  if(id==='vid'){const o=ranger('sortie',[['g24','Rec.709 gamma 2.4'],['g22','Rec.709 gamma 2.2'],['srgb','sRGB'],['dvi','DaVinci Wide Gamut Intermediate'],['lin','Linéaire Rec.709']]);
    P.push({nom:'sortie',grp,l:'Sortie',aide:'Ce que reçoit la suite de Resolve. Rec.709 gamma 2.4 dans la plupart des projets.',t:'menu',ids:o.map(x=>x[0]),opts:o.map(x=>x[1]),def:0,m:'',k:'sortie'});
    P.push({nom:'lock',grp,l:'Garder l\'exposition',aide:'La pellicule et le contraste ne changent pas la luminosité générale : le gris moyen reste gris moyen.',t:'check',def:1,m:'',k:'lock'});}}
{const rang=new Map();P.forEach(p=>rang.has(p.grp)||rang.set(p.grp,rang.size));P.sort((a,b)=>rang.get(a.grp)-rang.get(b.grp));} // un dossier d'un seul tenant
P.push({nom:'dose',grp:'Looks',l:'Dosage général',aide:'0 : image d\'origine. 100 : look complet.',t:'num',def:1,min:0,max:1,pas:.01,m:'',k:'dose'});
let n=0;for(const p of P){p.o=n;n+=p.t==='color'?3:1;}
/* Le catalogue rangé comme dans l'application : un menu par marque d'objectif, un par famille de pellicule */
const CATA=[];const cata=(nom,grp,l,cible,ids)=>{const r=P.findIndex(p=>p.nom===cible);ids=ranger(nom,ids.map(i=>[i]));CATA.push({nom,grp,l,r,val:ids.map(([i])=>P[r].ids.indexOf(i)),opts:ids.map(([i])=>P[r].opts[P[r].ids.indexOf(i)].replace(/^[^·]+ · /,''))});};
[...new Set(L.LENSES.map(s=>s.b))].forEach(b=>cata('marque_'+b.normalize('NFD').replace(/[^A-Za-z]/g,'').toLowerCase(),'Objectif · Choisir par marque',b,'lens_preset',L.LENSES.filter(s=>s.b===b).map(s=>s.id)));
L.STOCK_CATS.forEach(([k])=>cata('famille_'+k,'Pellicule · Choisir par famille',CAT[k],'film_stock',L.STOCKS.filter(s=>s.c===k).map(s=>s.id)));
const looks=ranger('looks',L.LOOKS.map(l=>[l.n,l.n])).map(l=>l[0]);
fs.writeFileSync(fOrdre,JSON.stringify(ordre,null,0).replace(/\],/g,'],\n')+'\n');

const lire=f=>fs.readFileSync(path.join(ici,f),'utf8'),commun=lire('src/commun.js');
const js=base+'\nconst PARAMS='+JSON.stringify(P.map(({grp,l,aide,opts,...r})=>r))+',LOOKN='+JSON.stringify(looks)+';\n'+commun+fs.readFileSync(path.join(ici,'src/pont.js'),'utf8');
new vm.Script(js);fs.mkdirSync(sortie,{recursive:true});fs.writeFileSync(path.join(sortie,'moteur.js'),js);
const q=s=>JSON.stringify(String(s)),oct=Buffer.from(js,'utf8'),hex=v=>[1,3,5].map(i=>parseInt(v.substr(i,2),16)/255);
let out='// Fabriqué par construire.mjs : ne pas modifier.\n#pragma once\nstruct Reglage{const char*nom,*grp,*label,*aide;char t;int o;double def[3],min,max,pas;const char*opts;};\nstatic const Reglage REGLAGES[]={\n';
for(const p of P){const d=p.t==='color'?hex(p.def):[p.def,0,0];out+=` {${q(p.nom)},${q(p.grp)},${q(p.l)},${q(p.aide)},'${{num:'n',check:'c',menu:'m',color:'r'}[p.t]}',${p.o},{${d.join()}},${p.min??0},${p.max??1},${p.pas??.01},${p.opts?q(p.opts.join('\n')):'nullptr'}},\n`;}
out+=`};\nstatic const int NREG=${P.length},NVAL=${n};\nstatic const char* const LOOKS_N[]={${looks.map(q).join()}};\nstatic const int NLOOKS=${looks.length};\nstruct Catalogue{const char*nom,*grp,*label;int r,n;const int*val;const char*opts;};\n`;
CATA.forEach((c,i)=>{out+=`static const int CAT${i}[]={${c.val.join()}};\n`;});
out+=`static const Catalogue CATALOGUES[]={\n${CATA.map((c,i)=>` {${q(c.nom)},${q(c.grp)},${q(c.l)},${c.r},${c.val.length},CAT${i},${q(c.opts.join('\n'))}},\n`).join('')}};\nstatic const int NCAT=${CATA.length};\n`;
{const i=P.findIndex(p=>p.nom==='lens_preset');out+=`static const int R_OBJECTIF=${i},PERSO=${P[i].ids.indexOf('perso')};\n`;}
fs.writeFileSync(path.join(sortie,'reglages.h'),out);
fs.writeFileSync(path.join(sortie,'moteur_js.h'),'#pragma once\nstatic const unsigned char MOTEUR_JS[]={'+[...oct].join()+',0};\nstatic const unsigned MOTEUR_JS_N='+oct.length+';\n');
/* La fenêtre : la page de Looks telle quelle, habillée comme dans l'application, plus src/page.js */
const habit=/const SKIN = `([^`]*)`/.exec(lire('../src/looks.ts'));if(!habit)throw new Error("habillage de Looks introuvable");
const fin='</body>',k=html.lastIndexOf(fin);if(k<0)throw new Error('fin de page introuvable');
const dedans=h=>h.replace(/<script src="([\w.-]+\.js)"[^>]*><\/script>/g,(_,f)=>'<script>'+lire('../public/studio8/'+f).replace(/<\/script/g,'<\\/script')+'</script>'); // la fenêtre n'a qu'un fichier : les scripts de la page y entrent
const page=dedans(html.slice(0,k))+`<style>${habit[1]}${lire('src/page.css')}</style>\n<script>${commun}${lire('src/page.js')}</script>\n`+html.slice(k),po=Buffer.from(page,'utf8');
new vm.Script(commun+lire('src/page.js'));fs.writeFileSync(path.join(sortie,'page.html'),page);
fs.writeFileSync(path.join(sortie,'page_html.h'),'#pragma once\nstatic const unsigned char PAGE_HTML[]={'+[...po].join()+',0};\nstatic const unsigned PAGE_HTML_N='+po.length+';\n');
console.log(`${P.length} réglages, ${looks.length} looks, moteur ${(oct.length/1024).toFixed(0)} Ko`);

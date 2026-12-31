// Essai du plugin dans un faux Photoshop (Chromium).  Usage : node plugin-photoshop/essais/essai.mjs <dossier « plugin » construit> <dossier des captures>
import fs from 'node:fs';import path from 'node:path';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const {chromium}=createRequire(import.meta.url)('playwright'),ici=path.dirname(fileURLToPath(import.meta.url)),[,,dossier,cap]=process.argv;fs.mkdirSync(cap,{recursive:true});
const nav=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']});
let faux=0;const dit=(ok,t)=>{if(!ok)faux++;console.log((ok?'ok   ':'RATÉ ')+t);},pause=ms=>new Promise(r=>setTimeout(r,ms));
async function panneau(l,h,avant,echelle=1){
  const ctx=await nav.newContext({viewport:{width:l,height:h},deviceScaleFactor:echelle}),p=await ctx.newPage(),err=[];p.on('pageerror',e=>err.push(e.message));p.on('console',m=>{if(m.type()==='error')err.push(m.text());});
  await p.route('http://s8.test/**',r=>{const f=new URL(r.request().url()).pathname.slice(1)||'index.html';
    if(f==='faux.js')return r.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(ici,'faux-photoshop.js'))});const q=path.join(dossier,f);if(!fs.existsSync(q))return r.fulfill({status:404,body:''});
    let b=fs.readFileSync(q);if(f==='index.html')b=b.toString().replace('<script src="main.js">','<script src="faux.js"></script><script>'+(avant||'')+'</script><script src="main.js">');return r.fulfill({contentType:f.endsWith('.js')?'text/javascript':'text/html; charset=utf-8',body:b});});
  await p.addInitScript(()=>{if(window===parent)return;window.uxpHost={postMessage:s=>{if(typeof s!=='string')throw new Error('texte seulement');setTimeout(()=>parent.dispatchEvent(new parent.MessageEvent('message',{data:s})));}};
    Object.defineProperty(window,'localStorage',{configurable:true,get(){throw new Error('SecurityError');}});Object.defineProperty(window,'indexedDB',{configurable:true,get(){throw new Error('SecurityError');}});});
  await p.goto('http://s8.test/');const v=()=>p.frames().find(f=>f.url().endsWith('page.html'));for(let i=0;!v()&&i<100;i++)await pause(50);await v().waitForFunction(()=>window.S8PS&&S8PS.essai,null,{timeout:30000});
  const calme=async(ms=40000)=>{const t=Date.now();let n=0;while(Date.now()-t<ms){await pause(60);const e=await v().evaluate(()=>({...S8PS.essai.etat(),d:dirty||!!raf,v:JSON.stringify(state)===S8PS.essai.PS.vu,pret:!!S8PS.essai.PS.doc}));if(e.pret&&!e.occ&&!e.aRendre&&!e.aFaire&&!e.d&&e.v){if(++n>2)return e;}else n=0;}throw new Error('jamais au repos');};
  return {p,v,err,calme,fin:()=>ctx.close(),regle:(fn,a)=>v().evaluate(fn,a)};
}
const film=s=>{const st=clone(NEUTRAL);st.film.on=true;st.film.stock=s;st.fin.on=true;st.fin.con=.15;state=sanitize(st);syncUI();changed();};
const ecart=async(P,a,b,m)=>P.p.evaluate(([a,b,m])=>{const A=FAUX[a],B=FAUX[b];let s=0,x=0,n=0;const h=[];for(let i=0;i<A.length;i++){const e=Math.abs(A[i]-B[i])/m*255;s+=e;if(e>x)x=e;h.push(e);n++;}h.sort((p,q)=>p-q);return {moyen:s/n,p99:h[Math.floor(n*.99)],max:x};},[a,b,m]);
const garde=(P,n)=>P.p.evaluate(n=>{FAUX[n]=FAUX.doc().composite();},n);

const essais={
async couleur(){ // calque natif : précision, une étape par geste, photo intacte
  for(const [bits,profil] of [[16,'sRGB IEC61966-2.1'],[8,'sRGB IEC61966-2.1'],[16,'Adobe RGB (1998)'],[16,'Display P3'],[16,'ProPhoto RGB']]){
    const P=await panneau(340,820,`FAUX.ouvre({W:300,H:200,bits:${bits},profil:${JSON.stringify(profil)},chemin:'/Users/x/a.tif'})`);await P.calme();await garde(P,'orig');
    const r=[];for(const s of ['portra400','velvia50','trix400']){await P.regle(film,s);const e=await P.calme();if(e.mode!=='lut')dit(false,'mode '+e.mode+' '+e.dit);await garde(P,'lut');
      await P.regle(()=>{S8PS.essai.PS.natif=false;S8PS.essai.PS.aFaire=true;});await P.calme();await garde(P,'px');const x=await ecart(P,'lut','px',bits===16?32768:255);r.push(x);
      dit(x.moyen<.6&&x.p99<4,`${bits} bits ${profil.slice(0,14)} ${s} : écart moyen ${x.moyen.toFixed(2)}, 99 % sous ${x.p99.toFixed(2)}, max ${x.max.toFixed(1)} (sur 255)`);
      await P.regle(()=>{S8PS.essai.PS.natif=true;});}
    const o=await ecart(P,'orig','lut',bits===16?32768:255);dit(o.moyen>2,'le look change la photo : '+o.moyen.toFixed(1));
    if(bits===16&&/sRGB/.test(profil))fs.writeFileSync(path.join(cap,'lut.icc'),Buffer.from(await P.p.evaluate(()=>FAUX.icc),'base64'));
    if(P.err.length)dit(false,P.err.join(' | '));await P.fin();}
},
async geste(){
  const P=await panneau(340,820,`FAUX.ouvre({W:300,H:200})`);await P.calme();await garde(P,'orig');const h=()=>P.p.evaluate(()=>FAUX.doc().hist.slice(0,FAUX.doc().hi+1).map(x=>x.name));
  dit((await h()).length===1,'ouvrir le panneau ne touche à rien');
  await P.regle(film,'portra400');await P.calme();dit((await h()).join('|')==='Ouvrir|Looks : couleur','premier réglage : '+(await h()).join('|'));
  const ids=await P.p.evaluate(()=>{const g=FAUX.doc().layers[0];return [g.name,...g.layers.map(l=>l.name)].join('/');});dit(ids==='Sixtine Studio 8/Couleur (Looks)','calques : '+ids);
  await P.p.evaluate(()=>{FAUX.luts=0;});
  const tirer=async(a,b)=>{await P.regle(()=>document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})));for(let i=0;i<=12;i++){await P.regle(v=>{state.fin.ev=v;changed();},a+(b-a)*i/12);await pause(90);}await P.regle(()=>document.body.dispatchEvent(new PointerEvent('pointerup',{bubbles:true})));await P.calme();};
  await tirer(0,.8);const n=await P.p.evaluate(()=>FAUX.luts);dit((await h()).length===3&&n>=3,`curseur glissé : ${n} mises à jour en direct, ${(await h()).length-2} étape d'historique`);
  await tirer(.8,.2);dit((await h()).length===4,'deuxième geste : une étape de plus ('+(await h()).length+')');
  const id=await P.p.evaluate(()=>FAUX.doc().arbre[0].enfants[0].lut.id);await tirer(.2,.3);dit(id!==await P.p.evaluate(()=>FAUX.doc().arbre[0].enfants[0].lut.id),'identifiant de profil différent à chaque table');
  // tout remettre à zéro : la photo d'origine
  await P.regle(()=>document.querySelector('#bReset').click());await P.calme();await garde(P,'fin');dit((await ecart(P,'orig','fin',32768)).max===0,'réinitialiser rend la photo d\'origine');
  // Photoshop occupé, puis libre
  await P.p.evaluate(()=>{FAUX.occupe=true;});await P.regle(film,'velvia50');const e=await P.v().waitForFunction(()=>/occupé/.test(S8PS.essai.etat().dit)&&S8PS.essai.etat().dit,null,{timeout:15000}).then(h=>h.jsonValue(),()=>'');dit(!!e,'occupé : « '+e+' »');await P.p.evaluate(()=>{FAUX.occupe=false;});dit((await P.calme()).mode==='lut','puis posé dès que Photoshop est libre');
  // l'utilisateur retouche dessous
  await P.p.evaluate(()=>FAUX.dans(async()=>{const d=FAUX.doc(),f=d.arbre[d.arbre.length-1];f.px=f.px.map(v=>v>>1);d.pousse('Pinceau');}));await pause(1200);dit(await P.regle(()=>!document.querySelector('#psRelire').hidden),'retouche sous le look : bouton Relire proposé');await P.regle(()=>document.querySelector('#psRelire').click());await P.calme();
  // avant / après
  const vis=()=>P.p.evaluate(()=>FAUX.doc().arbre[0].visible);await P.regle(()=>setBefore(true));await pause(200);const a=await vis();await P.regle(()=>setBefore(false));await pause(200);dit(!a&&await vis(),'« Avant » cache puis remontre le look dans Photoshop');
  if(P.err.length)dit(false,P.err.join(' | '));await P.fin();
},
async effets(){
  for(const [bits,c] of [[16,3],[8,3],[16,4]]){
    const P=await panneau(340,820,`FAUX.ouvre({W:900,H:600,bits:${bits},c:${c}})`);await P.calme();await garde(P,'orig');
    await P.regle(film,'portra400');await P.calme();await garde(P,'lut');await P.regle(()=>{state.grain.on=true;state.grain.amt=.5;state.hal.on=true;state.hal.amt=.6;syncUI();changed();});const e=await P.calme();dit(e.mode==='px',`${bits} bits, ${c} couches : effets posés (${e.dit})`);
    const s=await P.p.evaluate(()=>{const g=FAUX.doc().arbre[0];return g.enfants.map(l=>l.name+(l.visible?' visible':' caché')).join(' | ');});dit(/Grain et effets \(Looks\) visible/.test(s)&&/Couleur \(Looks\) caché/.test(s),s);
    await garde(P,'px');const x=await ecart(P,'lut','px',bits===16?32768:255);dit(x.moyen>.3&&x.moyen<12,'grain et halation en plus de la couleur : '+x.moyen.toFixed(2));
    if(c===4)dit(await P.p.evaluate(()=>{for(let i=3;i<FAUX.px.length;i+=4)if(FAUX.px[i]!==FAUX.orig[i])return false;return true;}),'transparence gardée');
    // le grain seul bouge : la photo garde ses effets pendant le geste, une seule étape
    const h0=await P.p.evaluate(()=>[FAUX.doc().hi,FAUX.luts]);await P.regle(()=>{state.grain.amt=.2;changed();});await P.calme();const h1=await P.p.evaluate(()=>[FAUX.doc().hi,FAUX.luts]);dit(h1[0]===h0[0]+1&&h1[1]===h0[1],'grain modifié : une étape, couleur non renvoyée');
    // couleur + effets dans le même geste : une seule étape
    await P.regle(()=>{state.fin.ev=.4;changed();});await P.calme();dit(await P.p.evaluate(()=>FAUX.doc().hi)===h1[0]+1,'couleur puis effets : une seule étape à annuler');
    await P.regle(()=>{state.grain.on=false;state.hal.on=false;syncUI();changed();});dit((await P.calme()).mode==='lut','effets coupés : retour au calque de couleur');
    if(P.err.length)dit(false,P.err.join(' | '));await P.fin();}
  // un réglage pendant le calcul l'arrête, et le dernier l'emporte
  const P=await panneau(340,820,`FAUX.ouvre({W:3000,H:2000})`);await P.calme();await P.regle(()=>{state.grain.on=true;state.grain.amt=.9;syncUI();changed();});await P.v().waitForFunction(()=>{if(!/effets… \d/.test(S8PS.essai.etat().dit))return false;state.grain.amt=.1;changed();return true;},null,{timeout:60000,polling:5});await P.calme(90000);const j=await P.p.evaluate(()=>[FAUX.doc().hi,(FAUX.disque['journal.txt']||'').split('\n').filter(l=>/effets/.test(l)).length]);dit(j[0]===1&&j[1]===1,`réglage pendant le calcul : un seul rendu posé (${j})`);
  if(P.err.length)dit(false,P.err.join(' | '));await P.fin();
},
async secours(){
  const P=await panneau(340,820,`FAUX.panne=true;FAUX.ouvre({W:300,H:200})`);await P.calme();await P.regle(film,'portra400');const e=await P.calme(),n=await P.p.evaluate(()=>FAUX.doc().arbre.map(l=>l.name+(l.enfants?'['+l.enfants.map(x=>x.name)+']':'')).join(' | '));
  dit(e.mode==='px'&&!e.natif&&n==='Sixtine Studio 8[Grain et effets (Looks)] | Fond','calque natif refusé : même look posé en pixels, rien en trop ('+n+')');dit(/refusé/.test(await P.p.evaluate(()=>FAUX.disque['journal.txt'])),'noté dans le journal');await P.fin();
  // sélection en cours : masque du groupe
  const S=await panneau(340,820,`FAUX.ouvre({W:300,H:200,sel:{left:0,top:0,right:150,bottom:200}})`);await S.calme();await garde(S,'orig');await S.regle(film,'velvia50');await S.calme();await garde(S,'fin');
  dit(await S.p.evaluate(()=>{let g=0,d=0;for(let y=0;y<200;y++)for(let x=0;x<300;x++){const i=(y*300+x)*3,e=Math.abs(FAUX.fin[i]-FAUX.orig[i]);if(x<150)g+=e;else d+=e;}return g>0&&d===0;}),'sélection : le look n\'agit que dedans');await S.fin();
  // document en partie vide : l'image est remise à sa place
  const V=await panneau(340,820,`FAUX.ouvre({W:300,H:200,c:4,vide:{left:60,top:40,right:240,bottom:160}})`);await V.calme();await garde(V,'orig');
  dit(await V.regle(()=>{const t=halfTable(),d=cur.data;return t[d[(100*300+30)*3]]===0&&t[d[(100*300+150)*3]]>0;}),'document en partie vide : bien placé');await V.fin();
},
async documents(){
  const P=await panneau(340,820,'');const voile=()=>P.regle(()=>document.body.classList.contains('sans')?document.querySelector('#psVoile').textContent:'');await pause(400);dit(/Ouvrez une photo/.test(await voile()),'sans photo : « '+await voile()+' »');
  await P.p.evaluate(()=>{FAUX.a=FAUX.ouvre({W:300,H:200,nom:'a.tif',chemin:'/x/a.tif'});});await P.v().waitForFunction(()=>S8PS.essai.PS.doc&&S8PS.essai.PS.doc.nom==='a.tif');await P.calme();dit(await voile()==='','photo ouverte : panneau prêt');await P.regle(film,'velvia50');await P.calme();
  await P.p.evaluate(()=>{FAUX.b=FAUX.ouvre({W:200,H:300,nom:'b.tif',chemin:'/x/b.tif'});});await P.v().waitForFunction(()=>S8PS.essai.PS.doc&&S8PS.essai.PS.doc.nom==='b.tif');await P.calme();dit(!await P.regle(()=>state.film.on),'autre photo : ses propres réglages (vierges)');
  await P.p.evaluate(()=>{FAUX.actif=FAUX.a;});await P.v().waitForFunction(()=>S8PS.essai.PS.doc&&S8PS.essai.PS.doc.nom==='a.tif');await P.calme();dit(await P.regle(()=>state.film.on&&state.film.stock==='velvia50'),'retour à la première : son look est là');
  for(const [o,t] of [["mode:'CMYKColorMode'",'RVB'],['bits:32','32 bits']]){await P.p.evaluate(o=>{FAUX.actif=0;eval(`FAUX.ouvre({W:60,H:40,px:new Uint8Array(7200),nom:'c',${o}})`);},o);await pause(1300);dit((await voile()).includes(t),'refus clair : « '+await voile()+' »');}
  await P.p.evaluate(()=>{FAUX.docs.length=0;FAUX.actif=0;});await pause(1300);dit(/Ouvrez/.test(await voile()),'tout fermé : message d\'accueil');
  // la mémoire : preset et look de la photo, après redémarrage
  await P.p.evaluate(()=>{FAUX.ouvre({W:300,H:200,nom:'a.tif',chemin:'/x/a.tif'});});await P.v().waitForFunction(()=>S8PS.essai.PS.doc);await P.calme();dit(await P.regle(()=>state.film.stock==='velvia50'&&state.film.on),'photo rouverte : look retrouvé par son chemin');
  await P.regle(()=>{document.querySelector('#bPre').click();document.querySelector('#preName').value='Mariage doré';document.querySelector('#preAdd').click();document.querySelector('#preClose').click();});await pause(700);const d=await P.p.evaluate(()=>FAUX.disque['looks.json']);
  const Q=await panneau(340,820,`FAUX.disque['looks.json']=${JSON.stringify(d)};FAUX.ouvre({W:300,H:200,nom:'a.tif',chemin:'/x/a.tif'})`);await Q.calme();dit(await Q.regle(()=>[...document.querySelectorAll('#selLook option')].some(o=>o.textContent==='Mariage doré')&&state.film.stock==='velvia50'),'après redémarrage : preset et look gardés');await Q.fin();
  const R=await panneau(340,820,`FAUX.disque['looks.json']='{abîmé';FAUX.ouvre({W:300,H:200})`);await R.calme();dit(true,'fichier de presets abîmé : le panneau s\'ouvre quand même');await R.fin();
  // fichiers
  await P.regle(()=>document.querySelector('#bSave').click());await pause(400);const f=await P.p.evaluate(()=>Object.keys(FAUX.fichiers));dit(f.some(n=>/^Studio8_look_velvia50.*json$/.test(n)),'look enregistré en fichier : '+f);
  await P.regle(()=>document.querySelector('#bReset').click());await P.calme();await P.p.evaluate(n=>{FAUX.choix=n;},f[0]);await P.regle(()=>document.querySelector('#bLoad').click());await pause(500);await P.calme();dit(await P.regle(()=>state.film.on&&state.film.stock==='velvia50')&&(await P.p.evaluate(()=>FAUX.types.join()))==='json','look relu depuis un fichier');
  if(P.err.length)dit(false,P.err.join(' | '));await P.fin();
},
async captures(){
  const ouvre=`FAUX.ouvre({W:1500,H:1000,nom:'Awa_studio_012.tif'})`;
  const P=await panneau(340,820,ouvre,2);await P.calme();await P.p.screenshot({path:path.join(cap,'340-accueil.png')});await P.regle(film,'portra400');await P.regle(()=>modOpen('film'));await P.calme();await P.p.screenshot({path:path.join(cap,'340-pellicule.png')});await P.regle(()=>{modOpen(null);document.querySelector('#psVue').click();});await pause(700);await P.p.screenshot({path:path.join(cap,'340-apercu.png')});await P.regle(()=>{document.querySelector('#bPre').click();});await pause(300);await P.p.screenshot({path:path.join(cap,'340-preset.png')});if(P.err.length)dit(false,P.err.join(' | '));await P.fin();
  const Q=await panneau(900,800,ouvre,2);await Q.calme();await Q.regle(film,'portra400');await Q.calme();await pause(400);await Q.p.screenshot({path:path.join(cap,'900.png')});await Q.fin();const R=await panneau(340,500,'');await pause(500);await R.p.screenshot({path:path.join(cap,'340-vide.png')});await R.fin();
}};
const choix=process.argv.slice(4),t0=Date.now();
const faire=L=>Promise.all(L.filter(n=>!choix.length||choix.includes(n)).map(n=>essais[n]().catch(e=>dit(false,n+' : '+e.message))));
await faire(['geste']);await faire(Object.keys(essais).filter(n=>n!=='geste')); // « geste » mesure une cadence : seul, sinon les autres essais le ralentissent
await nav.close();console.log(faux?faux+' RATÉ(S)':'TOUT EST BON',((Date.now()-t0)/1000).toFixed(0)+' s');process.exit(faux?1:0);

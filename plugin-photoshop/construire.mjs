// Prépare le plugin Photoshop à partir de Looks (public/studio8/index.html) : la page telle quelle, plus src/.
// Usage : node plugin-photoshop/construire.mjs <dossier de sortie>   → <sortie>/plugin/ et <sortie>/Sixtine-Studio-8-Photoshop.ccx
import fs from 'node:fs';import path from 'node:path';import vm from 'node:vm';import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
const ici=path.dirname(fileURLToPath(import.meta.url)),sortie=process.argv[2];if(!sortie)throw new Error('dossier de sortie manquant');
const lire=f=>fs.readFileSync(path.join(ici,f),'utf8'),dest=path.resolve(sortie,'plugin');
let page=lire('../public/studio8/index.html');
const habit=/const SKIN = `([^`]*)`/.exec(lire('../src/looks.ts'));if(!habit)throw new Error('habillage de Looks introuvable');
const change=(a,b)=>{const n=page.split(a).length-1;if(n!==1)throw new Error(`repère trouvé ${n} fois : ${a}`);page=page.replace(a,()=>b);};
const js=['src/base64.js','src/icc.js','src/page.js'].map(lire).join('\n');new vm.Script(js);new vm.Script(lire('src/pont.js'));
change("<script>try{parent.__s8pont&&parent.__s8pont(window)}catch(e){console.error(e)}</script>",`<script>${lire('src/pont.js')}</script>`);
change("<script>try{if(self===top)document.documentElement.classList.add('solo');}catch(e){}</script>",'');
change('<script src="mouvement.js"></script>',`<script>\n${lire('../public/studio8/mouvement.js')}</script>`); // un seul fichier : le catalogue du montage est recopié dans la page
const n=page.split('\n<script>\n').length-1;if(n!==3)throw new Error(`${n} scripts au lieu de 3`);page=page.split('\n<script>\n').join('\n<script type="text/s8">\n');
const k=page.lastIndexOf('</body>');page=page.slice(0,k)+`<style>${habit[1]}${lire('src/page.css')}</style>\n<script type="text/s8">\n${js}</script>\n`+page.slice(k);
fs.mkdirSync(path.join(dest,'icons'),{recursive:true});
fs.writeFileSync(path.join(dest,'page.html'),page);
const hote=lire('src/base64.js')+lire('src/main.js');new vm.Script(hote);fs.writeFileSync(path.join(dest,'main.js'),hote);
JSON.parse(lire('src/manifest.json'));for(const f of ['manifest.json','index.html'])fs.copyFileSync(path.join(ici,'src',f),path.join(dest,f));
for(const f of fs.readdirSync(path.join(ici,'src/icons')))fs.copyFileSync(path.join(ici,'src/icons',f),path.join(dest,'icons',f));
const ccx=path.resolve(sortie,'Sixtine-Studio-8-Photoshop.ccx');fs.rmSync(ccx,{force:true});
execFileSync('zip',['-q','-X','-D','-r',ccx,'manifest.json','index.html','main.js','page.html','icons'],{cwd:dest});
console.log(ccx,(fs.statSync(ccx).size/1024).toFixed(0)+' Ko');

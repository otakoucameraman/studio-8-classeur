// Même image, mêmes réglages, mais avec le moteur de Looks dans un vrai navigateur : la référence du plugin.
// node looks.cjs moteur.js L H entree.raw dossier cas1 cas2...   (un cas : « nom=valeur !look ... »)
const {chromium}=require('playwright'),fs=require('fs');const [,,mot,W,H,ent,dos,...cas]=process.argv;
(async()=>{const b=await chromium.launch({args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']}),p=await b.newPage();p.on('console',m=>console.log('page:',m.text()));p.on('pageerror',e=>console.log('ERREUR',e.message));
  await p.setContent('<canvas id=c></canvas>');await p.evaluate(({W,H,e})=>{const gl=c.getContext('webgl2',{antialias:false,alpha:false});for(const x of ['EXT_color_buffer_float','OES_texture_float_linear'])gl.getExtension(x);
    const bin=atob(e),u=new Uint8Array(bin.length);for(let i=0;i<u.length;i++)u[i]=bin.charCodeAt(i);window.SRC=new Float32Array(u.buffer);window.W=W;window.H=H;
    window.N={gl,get argLut(){return window.argLut;},envoi(t){gl.bindTexture(gl.TEXTURE_2D,t);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,W,H,gl.RGBA,gl.FLOAT,SRC);},retour(){window.OUT=new Float32Array(W*H*4);gl.readPixels(0,0,W,H,gl.RGBA,gl.FLOAT,OUT);}};},{W:+W,H:+H,e:fs.readFileSync(ent).toString('base64')});
  await p.addScriptTag({content:fs.readFileSync(mot,'utf8')+'\nwindow.LISTE=PARAMS;'});
  for(let i=0;i<cas.length;i++){const r=await p.evaluate(a=>{const L=window.LISTE,v=new Float64Array(L[L.length-1].o+1);let look=0,t=0;if(!window.pret){S8.init();window.pret=1;}
      for(const p of L)if(p.t==='color')[0,1,2].forEach(k=>v[p.o+k]=parseInt(p.def.substr(1+2*k,2),16)/255);else v[p.o]=p.def;
      for(const x of a.split(' ')){if(x==='!look')S8.look(look-1,v);else if(x==='!zero')S8.neutre(v);else if(x[0]==='!')S8.objectif(v);else{const [k,q]=x.split('=');if(k==='look')look=+q;else if(k==='t')t=+q;else{const P=L.find(p=>p.nom===k);q.split(',').forEach((y,j)=>v[P.o+j]=+y);}}}
      S8.image(v,'',W,H,t/25,25);const u=new Uint8Array(OUT.buffer);let s='';for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode.apply(null,u.subarray(i,i+32768));return btoa(s);},cas[i]);
    fs.writeFileSync(dos+'/ref'+i+'.raw',Buffer.from(r,'base64'));}
  await b.close();})().catch(e=>{console.error(e.message);process.exit(1);});

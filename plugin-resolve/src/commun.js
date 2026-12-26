/* Commun au plugin et à la fenêtre Looks : exposition conservée et pivot du contraste, mesurés sur une charte de gris, jamais sur le plan. L'image ne pompe pas, l'export est égal à l'aperçu, et la fenêtre montre ce que Resolve rendra. */
const MES={vus:new Map(),s:null,run:(...a)=>chainRun(...a)};
function mesureGris(L){const k=JSON.stringify(L);let m=MES.vus.get(k);if(m)return m;
  if(!MES.s){const w=256,h=144,f=new Float32Array(w*h*4);for(let y=0;y<h;y++)for(let x=0;x<w;x++){const o=(y*w+x)*4,t=(x+.5)/w*2-1,s=.18*Math.pow(2,2.3*t);f[o]=f[o+1]=f[o+2]=s;f[o+3]=1;}
    const t=mkTex(gl.RGBA16F,w,h);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,w,h,gl.RGBA,gl.FLOAT,f);MES.s=mkSet(w,h,t);}
  const im={W:256,H:144,space:'srgb',name:''};im.pv=MES.s;MES.s.am=null;MES.run(im,MES.s,L,true,true);
  m=im.nfit.map(f=>({g:f.g,bm:f.bm||0}));MES.vus.set(k,m);if(MES.vus.size>200)MES.vus.delete(MES.vus.keys().next().value);return m;}

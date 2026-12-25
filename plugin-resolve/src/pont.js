/* Pont entre le plugin (C++) et le moteur de Looks. « N » : fonctions fournies par le plugin. */
const FS_ENTREE=FS_VDEC.replace('texture(uTex,vUV)','texture(uTex,vec2(vUV.x,1.-vUV.y))'); /* Resolve range la première ligne en bas */
const FS_SORTIE=`uniform sampler2D uR,uS,uA;uniform int uO;uniform float uK,uP;
float e(float x){if(uO==2)return x<=.0031308?x*12.92:1.055*pow(x,1./2.4)-.055;if(uO==3)return x>.00262409?(log2(x+.0075)+7.)*.07329248:x*10.44426855;return pow(x,uO==1?1./2.2:1./2.4);}
vec3 enc3(vec3 c){if(uO==4)return c;if(uO==3)c=mat3(.5116583,.0940236,.0338957,.3318665,.8071225,.1662977,.1564752,.0988539,.7998066)*c;else c=clamp(c,0.,1.);return vec3(e(c.r),e(c.g),e(c.b));}
void main(){vec2 q=vec2(vUV.x,1.-vUV.y);if(uP>.5){o=texture(uA,vUV);return;}o=vec4(mix(enc3(texture(uS,q).rgb),enc3(texture(uR,q).rgb),uK),texture(uA,vUV).a);}`;
const mkVer=()=>'',mkBlend=()=>{}; /* les nœuds à masque ne passent pas dans Resolve */
argLut=N.argLut; /* même calcul, écrit en C++ */
const S8={sets:new Map(),mes:new Map(),ms:null,
  init(){if(!initGL({getContext:()=>N.gl}))throw new Error('OpenGL');PR.entree=mkProg(FS_ENTREE);PR.sortie=mkProg(FS_SORTIE);if(!GLX.float)throw new Error('Carte graphique sans calcul en virgule flottante');},
  etat(v,b){let st;try{st=b?sanitize(JSON.parse(b)):clone(DEF);}catch(e){st=clone(DEF);}const x={};
    for(const p of PARAMS){let q=v[p.o];if(p.t==='menu')q=p.ids[q]??p.ids[p.def];else if(p.t==='check')q=q>.5;else if(p.t==='color')q='#'+[0,1,2].map(i=>Math.round(Math.min(1,Math.max(0,v[p.o+i]))*255).toString(16).padStart(2,'0')).join('');
      if(p.m)st[p.m][p.k]=q;else if(p.k==='lock')st.lock=q;else x[p.k]=q;}
    st.prism.n=Math.round(st.prism.n);return {st,x};},
  vals(st,v){for(const p of PARAMS){const q=p.m?st[p.m][p.k]:p.k==='lock'?st.lock:undefined;if(q===undefined||p.nom==='vid_cam'||p.nom==='vid_ev'||p.nom==='vid_roll')continue; /* la caméra appartient au plan, pas au look */
      if(p.t==='menu'){let i=p.ids.indexOf(q);if(i<0&&typeof q==='number')i=p.ids.reduce((a,x,k)=>Math.abs(x-q)<Math.abs(p.ids[a]-q)?k:a,0);v[p.o]=Math.max(0,i);}
      else if(p.t==='color')[0,1,2].forEach(i=>{v[p.o+i]=parseInt(q.substr(1+i*2,2),16)/255;});else v[p.o]=+q;}return v;},
  look(i,v){const l=LOOKS.find(l=>l.n===LOOKN[i]);S8.vals(merge(DEF,l.s),v);return '';},
  neutre(v){S8.vals(NEUTRAL,v);v[PARAMS.find(p=>p.k==='lock').o]=0;return '';},
  lire(t,v){let o;try{o=JSON.parse(t);}catch(e){throw new Error('Ce n\'est pas un look de Sixtine Studio 8.');}const s=o&&o.state&&typeof o.state==='object'?o.state:o;if(!s||typeof s!=='object'||!s.film)throw new Error('Ce n\'est pas un look de Sixtine Studio 8.');
    const st=sanitize(s),L=nodeStates(st),m=[];S8.vals(st,v);if(noMask(L))m.push('les masques');if(L.some(n=>n.ref&&n.ref.on))m.push('la référence');
    return {b:st.chain||st.film.stock?JSON.stringify(st):'',m:m.length?'Look appliqué, sans '+m.join(' ni ')+'.':'Look appliqué.'};},
  ecrire(v,b){return JSON.stringify({app:'studio-8-vision',version:1,state:S8.etat(v,b).st});},
  objectif(v){const p=PARAMS.find(p=>p.nom==='lens_preset'),id=p.ids[v[p.o]];if(id&&id!=='perso'){const st=S8.etat(v,'').st;Object.assign(st.lens,lensV(id));S8.vals(st,v);}return '';},
  actifs(v){state=S8.etat(v,'').st;const r=new Float64Array(PARAMS.length).fill(1);
    PARAMS.forEach((p,i)=>{if(!p.m)return;const M=MODS.find(m=>m.id===p.m),c=M.c.find(c=>c.k===p.k);if(p.m!=='vid'&&p.k!=='on'&&!state[p.m].on)r[i]=0;else if(c&&c.show&&p.m!=='col'&&!c.show())r[i]=0;});return r;},
  /* Exposition conservée et pivot du contraste : mesurés sur une charte de gris, jamais sur le plan. L'image ne pompe pas et l'export est égal à l'aperçu. */
  mesure(L){const k=JSON.stringify(L);let m=S8.mes.get(k);if(m)return m;
    if(!S8.ms){const w=256,h=144,f=new Float32Array(w*h*4);for(let y=0;y<h;y++)for(let x=0;x<w;x++){const o=(y*w+x)*4,t=(x+.5)/w*2-1,s=.18*Math.pow(2,2.3*t);f[o]=f[o+1]=f[o+2]=s;f[o+3]=1;}
      const t=mkTex(gl.RGBA16F,w,h);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,w,h,gl.RGBA,gl.FLOAT,f);S8.ms=mkSet(w,h,t);}
    const im={W:256,H:144,space:'srgb',name:''};im.pv=S8.ms;S8.ms.am=null;chainRun(im,S8.ms,L,true,true);
    m=im.nfit.map(f=>({g:f.g,bm:f.bm||0}));S8.mes.set(k,m);if(S8.mes.size>200)S8.mes.delete(S8.mes.keys().next().value);return m;},
  image(v,b,W,H,t,fps){const {st,x}=S8.etat(v,b);let L=nodeStates(st);const nm=noMask(L);if(nm)L=nm.map(i=>L[i]);for(const n of L)if(n.ref)n.ref.on=false;
    const cle=W+'x'+H;let s=S8.sets.get(cle);S8.sets.delete(cle);if(!s){while(S8.sets.size>1){const [k,o]=S8.sets.entries().next().value;gl.deleteTexture(o.ent);o.src=null;freeSet(o);S8.sets.delete(k);}
      s=mkSet(W,H,null);s.ent=mkTex(gl.RGBA32F,W,H,gl.NEAREST);glCheck('image');}
    S8.sets.set(cle,s);
    N.envoi(s.ent);const cam=VCAM_BY[st.vid.cam]||VCAMS[1],vs=rt(s,'vsrc',W,H);pass(PR.entree,vs,{uTex:s.ent,uCv:cam[2],uM:cam[4],uRoll:st.vid.roll,uVGain:Math.pow(2,st.vid.ev)});s.src=vs.tex;
    const im={W,H,space:'srgb',name:'',fps,video:{currentTime:t,paused:true,seeking:false},pv:s};let res=vs;
    if(x.dose>0){const m=S8.mesure(L);im.nfit=m.map(q=>({g:q.g,bm:q.bm,refU:null,key:''}));const S=chainRun(im,s,L,false,true);res=rt(s,'res',W,H);
      draw(s,S,res,[0,0,W,H],{uA:[1/W,1/H],uB:[0,0],uLockG:m[L.length-1].g,uGrainRes:Math.max(W,H),uOutMode:2,uSeed:11+fclk(im)%4096});}
    let f=s.fin;if(!f){const tex=mkTex(gl.RGBA32F,W,H,gl.NEAREST),fbo=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);f=s.fin={tex,fbo,w:W,h:H};s.rts.set('fin',f);}
    pass(PR.sortie,f,{uR:res.tex,uS:vs.tex,uA:s.ent,uO:['g24','g22','srgb','dvi','lin'].indexOf(x.sortie),uK:x.dose,uP:x.dose<=0&&st.vid.cam==='g24'&&st.vid.ev===0&&x.sortie==='g24'?1:0}); /* dosage 0 : l'image d'origine, au bit près */glCheck('rendu');N.retour();return '';}
};
globalThis.S8=S8;
